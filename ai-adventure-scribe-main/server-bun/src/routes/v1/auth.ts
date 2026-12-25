/**
 * Auth Routes for Elysia
 *
 * Handles WorkOS OAuth flow:
 * - /v1/auth/login - Start OAuth flow, redirect to WorkOS
 * - /v1/auth/callback - Handle OAuth callback, create/update user
 * - /v1/auth/logout - Sign out user
 * - /v1/auth/test-login - Test automation endpoint (disabled in prod)
 *
 * Ported from /server/src/routes/v1/auth.ts
 */

import crypto from 'crypto';

import { eq } from 'drizzle-orm';
import { Elysia, t } from 'elysia';

import { authTokenExchangeRoutes } from './auth-token-exchange.js';
import { users } from '../../../../db/schema/index';
import { SIGN_IN_PATH, type SignInErrorCode } from '../../../../shared/auth/sign-in-errors.js';
import { db } from '../../lib/drizzle';
import { logger } from '../../lib/logger';
import {
  TEST_AUTH_USER_ID,
  isTestAuthEnabled,
  isTestAuthFlagOn,
  mintTestTokens,
  verifyTestRefreshToken,
} from '../../lib/test-auth.js';
import { createSimpleRateLimit } from '../../middleware/rate-limit.js';
import { relinkWorkosAccountIfNeeded } from '../../services/account-relink.js';
import { authTokenExchangeCodes } from '../../services/auth-token-exchange.js';
import { authenticatePassword } from '../../services/password-login.js';
import { workos, authConfig } from '../../services/workos';

import type { WorkOS } from '@workos-inc/node';

const OAUTH_STATE_COOKIE = 'ir_oauth_state';
/** Long enough to wait for an email code (#2313). The state is safe by its random nonce, not by a short life. */
const OAUTH_STATE_MAX_AGE_SECONDS = 60 * 30;

/**
 * WorkOS answers to a refresh that no retry can change: the person must sign in again (#2313).
 * `invalid_grant` is from https://workos.com/docs/authkit/session-resilience, the others are from
 * https://workos.com/docs/reference/authkit/authentication-errors. Every other failure is a fault
 * of WorkOS, of the network or of our own configuration, and the session may still be good.
 */
const SESSION_OVER_CODES = new Set<unknown>([
  'invalid_grant',
  'email_verification_required',
  'mfa_challenge',
  'mfa_enrollment',
  'organization_authentication_methods_required',
  'organization_selection_required',
  'radar_email_challenge',
  'radar_sms_challenge',
  'sso_required',
]);

/** The answer of WorkOS can hold an email or a token, so a log line gets only its code and status. */
function errorForLog(error: unknown): { name?: unknown; code?: unknown; status?: unknown } {
  const e = error as {
    name?: unknown;
    code?: unknown;
    error?: unknown;
    status?: unknown;
    rawData?: { code?: unknown };
  } | null;
  return { name: e?.name, code: e?.error ?? e?.rawData?.code ?? e?.code, status: e?.status };
}

/** The SDK keeps an OAuth `error` on the exception, and most `code` values only in `rawData`. */
function isSessionOver(error: unknown): boolean {
  const e = error as { error?: unknown; rawData?: { code?: unknown } } | null;
  return SESSION_OVER_CODES.has(e?.error) || SESSION_OVER_CODES.has(e?.rawData?.code);
}

if (process.env.NODE_ENV === 'production' && process.env.ENABLE_TEST_AUTH !== undefined) {
  logger.warn({
    msg: 'SECURITY_CONFIG_WARNING',
    alert: true,
    setting: 'ENABLE_TEST_AUTH',
    detail: 'Test authentication is disabled unconditionally in production',
  });
}

function normalizeReturnTo(value: string | undefined): string | null {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return null;

  try {
    const parsed = new URL(
      value,
      process.env.CORS_ORIGIN?.split(',')[0] || 'https://infiniterealms.app',
    );
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return path.startsWith('//') ? null : path;
  } catch {
    return null;
  }
}

function createOAuthState(returnTo: string | null): string {
  const payload = JSON.stringify({
    nonce: crypto.randomBytes(32).toString('base64url'),
    returnTo,
  });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

function returnToFromOAuthState(state: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(state, 'base64url').toString('utf8')) as {
      returnTo?: unknown;
    };
    return typeof payload.returnTo === 'string' ? normalizeReturnTo(payload.returnTo) : null;
  } catch {
    return null;
  }
}

function getCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const cookies = cookieHeader.split(';').map((entry) => entry.trim());
  for (const cookie of cookies) {
    const [key, ...rest] = cookie.split('=');
    if (key === name) {
      return rest.join('=') || null;
    }
  }
  return null;
}

function buildOAuthStateCookie(value: string, maxAgeSec: number): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${OAUTH_STATE_COOKIE}=${value}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}

function createFrontendTokenExchangeRedirect(
  accessToken: string,
  refreshToken: string,
  returnTo: string | null,
): string {
  const exchangeCode = authTokenExchangeCodes.issue({ accessToken, refreshToken });
  const frontendUrl = process.env.CORS_ORIGIN?.split(',')[0] || 'https://infiniterealms.app';
  const params = new URLSearchParams({ code: exchangeCode });
  if (returnTo) params.set('returnTo', returnTo);
  return `${frontendUrl}/auth/callback?${params.toString()}`;
}

/** A failed sign-in ends on our own sign-in page, never on JSON at the API address (#2313). */
function createSignInErrorRedirect(error: SignInErrorCode, returnTo: string | null): string {
  const frontendUrl = process.env.CORS_ORIGIN?.split(',')[0] || 'https://infiniterealms.app';
  const params = new URLSearchParams({ error });
  if (returnTo) params.set('returnTo', returnTo);
  return `${frontendUrl}${SIGN_IN_PATH}?${params.toString()}`;
}

function getPendingAuthenticationToken(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const err = error as Record<string, unknown>;

  if (typeof err.pending_authentication_token === 'string' && err.pending_authentication_token) {
    return err.pending_authentication_token;
  }
  if (typeof err.pendingAuthenticationToken === 'string' && err.pendingAuthenticationToken) {
    return err.pendingAuthenticationToken;
  }

  if (err.rawData && typeof err.rawData === 'object') {
    const raw = err.rawData as Record<string, unknown>;
    if (typeof raw.pending_authentication_token === 'string' && raw.pending_authentication_token) {
      return raw.pending_authentication_token;
    }
    if (typeof raw.pendingAuthenticationToken === 'string' && raw.pendingAuthenticationToken) {
      return raw.pendingAuthenticationToken;
    }
  }

  if (Array.isArray(err.errors)) {
    for (const item of err.errors) {
      if (item && typeof item === 'object') {
        const itemObj = item as Record<string, unknown>;
        if (
          typeof itemObj.pending_authentication_token === 'string' &&
          itemObj.pending_authentication_token
        ) {
          return itemObj.pending_authentication_token;
        }
        if (
          typeof itemObj.pendingAuthenticationToken === 'string' &&
          itemObj.pendingAuthenticationToken
        ) {
          return itemObj.pendingAuthenticationToken;
        }
      }
    }
  }

  return null;
}

function getPendingAuthReasonCode(error: unknown): 'mfa_required' | 'email_verification_required' {
  if (error && typeof error === 'object') {
    const err = error as Record<string, unknown>;
    const code = String(err.code || err.error || '').toLowerCase();
    const msg = String(err.message || err.errorDescription || '').toLowerCase();
    const raw = err.rawData ? JSON.stringify(err.rawData).toLowerCase() : '';

    if (
      code.includes('mfa') ||
      code.includes('totp') ||
      msg.includes('mfa') ||
      msg.includes('totp') ||
      raw.includes('mfa') ||
      raw.includes('totp')
    ) {
      return 'mfa_required';
    }
  }
  return 'email_verification_required';
}

const DEFAULT_PASSWORD_LOGIN_RATE_LIMIT = {
  windowMs: 60_000,
  max: 5,
  key: 'auth-password-login',
};

export interface PasswordLoginRouteOptions {
  workos?: Pick<WorkOS, 'userManagement'>;
  clientId?: string;
  getTesterEmails?: () => string | undefined;
  rateLimit?: typeof DEFAULT_PASSWORD_LOGIN_RATE_LIMIT;
}

export function createPasswordLoginRoutes({
  workos: workosClient = workos,
  clientId = authConfig.clientId,
  getTesterEmails = () => process.env.TESTER_LOGIN_EMAILS,
  rateLimit = DEFAULT_PASSWORD_LOGIN_RATE_LIMIT,
}: PasswordLoginRouteOptions = {}) {
  return new Elysia({ name: 'auth-password-login' }).use(createSimpleRateLimit(rateLimit)).post(
    '/password-login',
    async ({ body, set }) => {
      const rawTesterEmails = getTesterEmails() ?? '';
      const allowedEmails = rawTesterEmails
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean);

      const requestEmail = body.email.trim().toLowerCase();

      if (allowedEmails.length === 0 || !allowedEmails.includes(requestEmail)) {
        set.status = 404;
        return { error: 'Not found' };
      }

      try {
        return await authenticatePassword(requestEmail, body.password, clientId, workosClient);
      } catch (error) {
        logger.warn({
          msg: 'Password login failed',
          error: error instanceof Error ? error.message : String(error),
        });

        set.status = 401;

        if (getPendingAuthenticationToken(error)) {
          return { error: getPendingAuthReasonCode(error) };
        }

        return { error: 'Invalid email or password' };
      }
    },
    {
      body: t.Object({
        email: t.String({ format: 'email', maxLength: 320 }),
        password: t.String({ minLength: 1, maxLength: 1024 }),
      }),
    },
  );
}

export const passwordLoginRoutes = createPasswordLoginRoutes();

export const authRoutes = new Elysia({ prefix: '/v1/auth' })
  .use(authTokenExchangeRoutes)
  .use(passwordLoginRoutes)
  /**
   * Start OAuth flow - redirect to WorkOS hosted login
   * GET /v1/auth/login
   */
  .get('/login', ({ redirect, request, set, query }) => {
    try {
      const requestedReturnTo = typeof query?.returnTo === 'string' ? query.returnTo : undefined;
      if (requestedReturnTo !== undefined && !normalizeReturnTo(requestedReturnTo)) {
        set.status = 400;
        return { error: 'Invalid return destination' };
      }
      const returnTo = normalizeReturnTo(requestedReturnTo);
      let state = createOAuthState(returnTo);
      // A browser drops a cookie above 4096 bytes, and the sign-in with it. The person can do without
      // the page to go back to (#2313).
      if (buildOAuthStateCookie(state, OAUTH_STATE_MAX_AGE_SECONDS).length > 4096) {
        state = createOAuthState(null);
      }
      const authorizationUrl = workos.userManagement.getAuthorizationUrl({
        provider: 'authkit',
        clientId: authConfig.clientId,
        redirectUri: authConfig.redirectUri,
        state,
        // Force account selection screen in Google OAuth
        prompt: 'select_account',
      });

      const existingCookie = request.headers.get('cookie');
      const hadPriorState = Boolean(getCookieValue(existingCookie, OAUTH_STATE_COOKIE));
      set.headers['Set-Cookie'] = buildOAuthStateCookie(state, OAUTH_STATE_MAX_AGE_SECONDS);

      if (hadPriorState) {
        logger.warn({ msg: 'Replacing existing OAuth state cookie' });
      }

      return redirect(authorizationUrl);
    } catch (error) {
      logger.error({ msg: 'Error generating authorization URL', error });
      set.status = 500;
      return { error: 'Failed to generate authorization URL' };
    }
  })

  /**
   * Handle OAuth callback from WorkOS
   * GET /v1/auth/callback?code=xxx
   */
  .get('/callback', async ({ query, request, redirect, set }) => {
    const code = query.code as string | undefined;
    const state = query.state as string | undefined;
    const returnTo = state ? returnToFromOAuthState(state) : null;

    const cookieState = getCookieValue(request.headers.get('cookie'), OAUTH_STATE_COOKIE);
    const stateMatches = Boolean(state) && state === cookieState;
    // A state works once. A cookie that does not match belongs to a newer tab, which still needs it.
    if (stateMatches) set.headers['Set-Cookie'] = buildOAuthStateCookie('', 0);

    if (!code) {
      return redirect(createSignInErrorRedirect('sign_in_not_finished', returnTo));
    }

    if (!stateMatches) {
      logger.warn({
        msg: 'OAuth state validation failed',
        hasState: Boolean(state),
        hasCookieState: Boolean(cookieState),
      });
      return redirect(
        createSignInErrorRedirect(
          state && cookieState ? 'sign_in_replaced' : 'sign_in_expired',
          returnTo,
        ),
      );
    }

    try {
      // Exchange authorization code for user session
      const { user, accessToken, refreshToken } = await workos.userManagement.authenticateWithCode({
        code,
        clientId: authConfig.clientId,
      });

      // #206: a WorkOS environment switch hands every returning user a new
      // id; re-link their old account (verified-email match) before the
      // upsert below would create a fresh empty one. A failed re-link must
      // never block sign-in, and it must not be sealed by the upsert either:
      // if the re-link threw, skip the insert this once — a users row under
      // the new id would make every later callback take the account as
      // already-linked and the re-link would never retry. The row is
      // created by the next callback instead, after the re-link retries.
      let relinkFailed = false;
      try {
        await relinkWorkosAccountIfNeeded(
          {
            id: user.id,
            email: user.email,
            emailVerified: user.emailVerified,
          },
          workos,
        );
      } catch (error) {
        relinkFailed = true;
        // Ids-only logging rule: the raw error can carry the email as a bound
        // query parameter (a failed users.email lookup), so log name/code only.
        const e = error as { name?: unknown; code?: unknown };
        logger.error({
          msg: 'WORKOS_ACCOUNT_RELINK_FAILED',
          userId: user.id,
          errorName: typeof e?.name === 'string' ? e.name : 'Error',
          errorCode: typeof e?.code === 'string' ? e.code : undefined,
        });
      }

      // ⚡ Bolt: Optimized N+1 query pattern by replacing 'find-then-upsert' with a single atomic UPSERT.
      // This reduces database round-trips from 2 down to 1 for every authentication callback.
      //
      // #1040: the insert is skipped for an unverified email too. A sign-up
      // can claim any address, and only the inbox owner can verify it — a
      // row created for an unverified claim would sit beside the real
      // owner's row, and their later re-link would find two matches and
      // move nothing, permanently. The sign-in itself still succeeds; the
      // row is created by the first verified sign-in instead, and an
      // existing row is left untouched until then.
      if (!relinkFailed && user.emailVerified) {
        await db
          .insert(users)
          .values({
            id: user.id,
            email: user.email,
            plan: 'free',
            firstName: user.firstName || null,
            lastName: user.lastName || null,
          })
          .onConflictDoUpdate({
            target: users.id,
            set: {
              email: user.email,
              firstName: user.firstName || null,
              lastName: user.lastName || null,
              updatedAt: new Date(),
            },
          });
      } else if (!user.emailVerified) {
        logger.info({
          msg: 'WORKOS_ACCOUNT_UPSERT_SKIPPED_UNVERIFIED_EMAIL',
          userId: user.id,
        });
      }

      return redirect(createFrontendTokenExchangeRedirect(accessToken, refreshToken, returnTo));
    } catch (error) {
      logger.error({ msg: 'OAuth callback error', error: errorForLog(error) });
      return redirect(createSignInErrorRedirect('auth_failed', returnTo));
    }
  })

  /**
   * Refresh access token using refresh token
   * POST /v1/auth/refresh
   *
   * WorkOS access tokens expire after ~5 minutes by default.
   * Use this endpoint to get a new access token without requiring re-login.
   */
  .post('/refresh', async ({ body, set }) => {
    const refreshToken = (body as any)?.refreshToken as string | undefined;

    if (!refreshToken) {
      set.status = 400;
      return { error: 'Missing refresh token' };
    }

    const testUserId = verifyTestRefreshToken(refreshToken);
    if (testUserId) {
      const testUser = await db.query.users.findFirst({
        where: eq(users.id, testUserId),
      });

      if (!testUser) {
        set.status = 401;
        return { error: 'Failed to refresh token - please log in again' };
      }

      return mintTestTokens(testUser);
    }

    try {
      // Exchange refresh token for new access token
      const { accessToken, refreshToken: newRefreshToken } =
        await workos.userManagement.authenticateWithRefreshToken({
          refreshToken,
          clientId: authConfig.clientId,
        });

      return {
        accessToken,
        refreshToken: newRefreshToken,
      };
    } catch (error) {
      logger.error({ msg: 'Token refresh error', error: errorForLog(error) });
      // The client ends the session in every tab on a 401, so only WorkOS's own verdict sends one.
      if (isSessionOver(error)) {
        set.status = 401;
        return { error: 'Failed to refresh token - please log in again' };
      }
      set.status = 503;
      return { error: 'We could not renew your sign-in right now. You are still signed in.' };
    }
  })

  /**
   * Sign out and clear WorkOS session
   * GET /v1/auth/logout?session_id=xxx
   */
  .get('/logout', ({ query, redirect }) => {
    const frontendUrl = process.env.CORS_ORIGIN?.split(',')[0] || 'https://infiniterealms.app';

    try {
      const sessionId = query.session_id as string | undefined;

      if (!sessionId) {
        logger.warn('No session ID provided for logout');
        return redirect(frontendUrl);
      }

      // Get WorkOS logout URL with return redirect
      const logoutUrl = workos.userManagement.getLogoutUrl({
        sessionId,
        returnTo: frontendUrl,
      });

      return redirect(logoutUrl);
    } catch (error) {
      logger.error({ msg: 'Logout error', error });
      return redirect(frontendUrl);
    }
  })

  /**
   * Test authentication endpoint for automated testing
   * GET /v1/auth/test-login (requires x-test-auth-secret header)
   *
   * SECURITY: Available only outside production when ENABLE_TEST_AUTH is set.
   */
  .get('/test-login', async ({ query, headers, redirect, set }) => {
    // SECURITY: Never expose this route unless test auth is fully enabled.
    // Production and any non-enabled configuration look like a missing route;
    // a running server that enabled test auth but has no secret keeps its 401.
    if (!isTestAuthEnabled()) {
      const secretMissing =
        process.env.NODE_ENV !== 'production' &&
        isTestAuthFlagOn() &&
        !process.env.TEST_AUTH_SECRET;

      set.status = secretMissing ? 401 : 404;
      return { error: secretMissing ? 'Unauthorized' : 'Not found' };
    }

    const headerSecret = headers['x-test-auth-secret'];
    const querySecret = query.secret as string | undefined;

    if (querySecret) {
      logger.warn({ msg: 'Deprecated test auth query secret usage detected' });
    }

    // Verify test auth secret
    if (headerSecret !== process.env.TEST_AUTH_SECRET) {
      set.status = 401;
      return { error: 'Unauthorized' };
    }

    try {
      // Get test user from database
      const testUser = await db.query.users.findFirst({
        where: eq(users.id, TEST_AUTH_USER_ID),
      });

      if (!testUser) {
        set.status = 401;
        return { error: 'Unauthorized' };
      }

      const { accessToken, refreshToken } = mintTestTokens(testUser);

      logger.info({ msg: '[TEST AUTH] Generated tokens for test user', email: testUser.email });
      return redirect(createFrontendTokenExchangeRedirect(accessToken, refreshToken, null));
    } catch (error) {
      logger.error({ msg: 'Test login error', error });
      set.status = 500;
      return { error: 'Failed to generate test tokens' };
    }
  });

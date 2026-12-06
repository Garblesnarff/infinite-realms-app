/* eslint-disable max-lines */
/* eslint-disable import/order */
import { existsSync } from 'node:fs';
import { cors } from '@elysiajs/cors';
import { staticPlugin } from '@elysiajs/static';
import { swagger } from '@elysiajs/swagger';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { logger } from './lib/logger';
import { register } from './lib/metrics';
import { createRequestPipelineApp, setSecurityHeaders } from './http-pipeline.js';
import { appRouter, createContext } from './trpc/index.js';
import { wsPlugin } from './ws';
import { wsTicketRoutes } from './routes/v1/ws-ticket';
import { blogRoutes } from './routes/blog.js';
import { chronicleRoutes } from './routes/chronicle.js';
import { landingRoutes } from './routes/landing.js';
import { publicMetaRoutes } from './routes/public-meta.js';
import { seoRoutes } from './routes/seo.js';
import { authRoutes } from './routes/v1/auth';
import { charactersRoutes } from './routes/v1/characters';
import { llmRoutes } from './routes/v1/llm';
import { imageRoutes } from './routes/v1/images';
import { ttsRoutes } from './routes/v1/tts';
import { blogAdminAuthRoutes } from './routes/blog-admin-auth';
import { billingRoutes } from './routes/v1/billing';
import { combatRoutes } from './routes/v1/combat';
import { tacticalMapRoutes } from './routes/v1/tactical-maps';
import { storyMapRoutes } from './routes/v1/story-map';
import { handoutRoutes } from './routes/v1/handouts';
import { inventoryRoutes } from './routes/v1/inventory';
import { loadoutRoutes } from './routes/v1/loadout';
import { spellSlotsUtilityRoutes } from './routes/v1/spell-slots';
import { progressionRoutes } from './routes/v1/progression';
import { restRoutes } from './routes/v1/rest';
import { classFeaturesRoutes } from './routes/v1/class-features';
import { observabilityRoutes } from './routes/v1/observability';
import { encountersRoutes } from './routes/v1/encounters';
import { campaignsRoutes } from './routes/v1/campaigns';
import { publicCampaignTemplateRoutes } from './routes/v1/public-campaign-templates';
import { sessionsRoutes } from './routes/v1/sessions';
import { chroniclesV1Routes } from './routes/v1/chronicles';
import { sessionMessageRoutes } from './routes/v1/session-messages';
import { companionRoutes } from './routes/v1/companions';
import { memoryRoutes } from './routes/v1/memories';
import { memoryExtractionRoutes } from './routes/v1/memory-extraction';
import { narrativeFactRoutes } from './routes/v1/narrative-facts.js';
import { personalityRoutes } from './routes/v1/personality';
import { adminRoutes } from './routes/v1/admin';
import { spellsRoutes } from './routes/v1/spells';
import { feedbackRoutes } from './routes/v1/feedback';
import { waitlistRoutes } from './routes/v1/waitlist';
import { internalRoutes } from './routes/v1/internal';
import { telemetryRoutes } from './routes/v1/telemetry';
import { issue1784DataRoutes } from './routes/v1/issue-1784-data';
import { securedGameDataRoutes } from './routes/v1/secured-game-data';
import { worldBuilderRoutes } from './routes/v1/world-builder';
import { blogApiRoutes } from './routes/v1/blog';
import { llmsRoutes } from './routes/llms.js';
import { buildHealthPayload } from './lib/health-payload.js';
import { versionRoutes } from './routes/version.js';
import { cspReportRoutes } from './routes/csp-report.js';

export function createApp() {
  if (
    process.env.NODE_ENV === 'production' &&
    process.env.TRUST_PROXY_HEADERS !== 'true' &&
    process.env.TRUST_PROXY_HEADERS !== '1'
  ) {
    logger.error({
      msg: 'SECURITY_CONFIG_ERROR',
      alert: true,
      setting: 'TRUST_PROXY_HEADERS',
      detail: 'Production rate limiting will collapse all proxied users into one IP bucket',
    });
  }
  const app = createRequestPipelineApp()
    // Security headers on normal responses; the pipeline's onError covers
    // 404s and thrown errors (it always returns, so no later onError runs).
    .onBeforeHandle(setSecurityHeaders)
    // CORS configuration (matching Express setup)
    // Allow localhost on any port for development, and production origins from env
    .use(
      cors({
        origin: (request: Request) => {
          const originHeader = request.headers.get('origin');

          // Allow requests with no origin
          if (!originHeader) return true;

          // Allow any localhost origin regardless of port
          if (
            originHeader.startsWith('http://localhost:') ||
            originHeader.startsWith('https://localhost:') ||
            originHeader.startsWith('http://127.0.0.1:') ||
            originHeader.startsWith('https://127.0.0.1:')
          ) {
            return true;
          }

          // For production, check against environment variable
          const allowedOrigins = process.env.CORS_ORIGIN?.split(',') || [];
          return allowedOrigins.includes(originHeader);
        },
        credentials: true,
        // The browser hides every response header from cross-origin JS unless
        // it is listed here. The app is served from infiniterealms.app while
        // the bundle calls https://api.infiniterealms.app, so without this the
        // client's res.headers.get('x-request-id') returns null and the whole
        // request-id join is silently inert. `allowedHeaders` below governs
        // the REQUEST direction and does not substitute for this. (#2050 D)
        exposeHeaders: ['x-request-id'],
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: [
          'Content-Type',
          'Authorization',
          'X-Request-Id',
          'x-request-id',
          'X-Release',
          'x-release',
          'X-Environment',
          'x-environment',
        ],
      }),
    )
    // Swagger documentation
    .use(
      swagger({
        documentation: {
          info: {
            title: 'InfiniteRealms API',
            version: '2.0.0',
            description: 'Elysia-based API for InfiniteRealms',
          },
          tags: [
            { name: 'Health', description: 'Health check endpoints' },
            { name: 'Metrics', description: 'Prometheus metrics' },
          ],
        },
      }),
    )
    // Static file serving for /dist/assets. Mounted only when the directory exists:
    // the plugin rejects on a missing directory (#1940).
    .use(
      existsSync(process.env.VITE_CLIENT_DIST || 'dist')
        ? staticPlugin({
            assets: process.env.VITE_CLIENT_DIST || 'dist',
            prefix: '/assets',
            alwaysStatic: true,
          })
        : (app) => app,
    )
    // Static file serving for blog assets (uses absolute path from project root).
    // Mounted only when the directory exists (#1940).
    .use(
      existsSync('/var/www/infiniterealms/ai-adventure-scribe-main/dist/blog-assets')
        ? staticPlugin({
            assets: '/var/www/infiniterealms/ai-adventure-scribe-main/dist/blog-assets',
            prefix: '/blog-assets',
            alwaysStatic: true,
          })
        : (app) => app,
    )
    // Health check endpoint
    .get('/health', () => buildHealthPayload(), {
      detail: {
        tags: ['Health'],
        description: 'Health check endpoint',
      },
    })
    // Deployed commit + live client bundle; public, no secrets (#2293)
    .use(versionRoutes)
    // CSP violation report collector; public, no auth (#283)
    .use(cspReportRoutes)
    // Prometheus metrics endpoint
    .get(
      '/metrics',
      async ({ request, set }) => {
        const metricsToken = process.env.METRICS_TOKEN;
        const allowlistRaw = process.env.METRICS_ALLOWLIST;
        const allowlist = allowlistRaw
          ? allowlistRaw
              .split(',')
              .map((v) => v.trim())
              .filter(Boolean)
          : [];

        const metricsPublic =
          process.env.METRICS_PUBLIC === 'true' || process.env.METRICS_PUBLIC === '1';

        if (
          !metricsPublic &&
          process.env.NODE_ENV === 'production' &&
          !metricsToken &&
          allowlist.length === 0
        ) {
          set.status = 403;
          return { error: 'Metrics endpoint is not configured for public access' };
        }

        if (metricsToken || allowlist.length > 0) {
          const authHeader = request.headers.get('authorization') || '';
          const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
            ? authHeader.slice(7).trim()
            : null;
          const headerToken = request.headers.get('x-metrics-token');
          const suppliedToken = bearerToken || headerToken;

          if (metricsToken && suppliedToken !== metricsToken) {
            set.status = 401;
            return { error: 'Unauthorized' };
          }

          if (allowlist.length > 0) {
            const trustProxy =
              process.env.TRUST_PROXY_HEADERS === 'true' || process.env.TRUST_PROXY_HEADERS === '1';
            const forwardedFor = trustProxy ? request.headers.get('x-forwarded-for') : null;
            const realIp = trustProxy ? request.headers.get('x-real-ip') : null;
            const clientIp = forwardedFor ? forwardedFor.split(',')[0].trim() : realIp || '';

            if (!clientIp || !allowlist.includes(clientIp)) {
              set.status = 403;
              return { error: 'Forbidden' };
            }
          }
        }

        set.headers['Content-Type'] = register.contentType;
        return register.metrics();
      },
      {
        detail: {
          tags: ['Metrics'],
          description: 'Prometheus metrics endpoint',
        },
      },
    );

  // Auth routes (REST API for OAuth flow)
  app.use(authRoutes);

  // Character routes (spell data, etc.)
  app.use(charactersRoutes);
  app.use(issue1784DataRoutes);

  // LLM routes (AI text generation)
  app.use(llmRoutes);

  // Image routes (AI image generation)
  app.use(imageRoutes);
  app.use(ttsRoutes);

  // Blog admin auth routes (separate from WorkOS)
  app.use(blogAdminAuthRoutes);

  // Billing routes (Stripe subscription management)
  app.use(billingRoutes);

  // Combat routes (D&D 5E combat system)
  app.use(combatRoutes);
  app.use(tacticalMapRoutes);
  // #1753: the story region map for a player campaign.
  app.use(storyMapRoutes);
  app.use(handoutRoutes);

  // Inventory routes (D&D 5E inventory management)
  app.use(inventoryRoutes);

  // Equipped loadout (what the DM prompt is built from)
  app.use(loadoutRoutes);

  // Spell slots routes (D&D 5E spell slot tracking; character-specific
  // routes were removed in the 2026-07-22 dead-code sweep)
  app.use(spellSlotsUtilityRoutes);

  // Progression routes (D&D 5E XP and leveling)
  app.use(progressionRoutes);

  // Rest routes (D&D 5E short/long rest mechanics)
  app.use(restRoutes);

  // Class features routes (D&D 5E class features and subclasses)
  app.use(classFeaturesRoutes);

  // Observability routes (frontend error/metric logging)
  app.use(observabilityRoutes);

  // Telemetry routes (client-side continuity-failure alerting, auth-gated)
  app.use(telemetryRoutes);

  // Encounters routes (encounter telemetry)
  app.use(encountersRoutes);

  // Campaigns routes (campaign CRUD)
  app.use(campaignsRoutes);
  app.use(publicCampaignTemplateRoutes);

  // Sessions routes (game session management)
  app.use(sessionsRoutes);
  app.use(chroniclesV1Routes);
  app.use(securedGameDataRoutes);
  app.use(worldBuilderRoutes);
  app.use(sessionMessageRoutes);
  app.use(companionRoutes);
  app.use(memoryRoutes);
  app.use(memoryExtractionRoutes);
  app.use(narrativeFactRoutes);

  // Personality routes (D&D personality elements)
  app.use(personalityRoutes);

  // Admin routes (system maintenance)
  app.use(adminRoutes);

  // Spells routes (D&D spell data)
  app.use(spellsRoutes);

  // Waitlist routes (landing page signups)
  app.use(waitlistRoutes);

  // Feedback routes (Send feedback modal)
  app.use(feedbackRoutes);

  // Internal routes (CI/CD automation)
  app.use(internalRoutes);

  // Blog API routes (CRUD for blog posts, categories, tags)
  app.use(blogApiRoutes);

  // tRPC integration using native fetch adapter (compatible with tRPC v11)
  // Mount tRPC at /api/trpc/* endpoint with context creation
  app.all('/api/trpc/*', async ({ request }) => {
    return fetchRequestHandler({
      endpoint: '/api/trpc',
      req: request,
      router: appRouter,
      createContext: (options) => createContext(options),
    });
  });

  // SSR routes (React Server-Side Rendering with Web Streams)
  app.use(blogRoutes);
  app.use(chronicleRoutes);
  app.use(landingRoutes);
  app.use(seoRoutes);
  // Public SPA pages with server-injected head meta (#227 AU-06).
  // nginx must proxy these exact paths to the backend (nginx.conf.example);
  // without that they fall through to the static index.html as before.
  app.use(publicMetaRoutes);

  // LLM documentation routes (llms.txt standard)
  app.use(llmsRoutes);

  // Short-lived one-time tickets for the WebSocket upgrade (no token in the URL)
  app.use(wsTicketRoutes);

  // WebSocket support for real-time Foundry VTT collaboration
  app.use(wsPlugin);

  return app;
}

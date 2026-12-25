/**
 * What `POST /v1/auth/refresh` answers when it gives no new tokens (#2313).
 * `auth-sign-in-2313.test.ts` asserts that the real route sends exactly these; the client tests
 * feed the same replies to the real TokenService.
 */
export const REFRESH_SESSION_OVER_REPLY = {
  status: 401,
  body: { error: 'Failed to refresh token - please log in again' },
};

export const REFRESH_UNAVAILABLE_REPLY = {
  status: 503,
  body: { error: 'We could not renew your sign-in right now. You are still signed in.' },
};

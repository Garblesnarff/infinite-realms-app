/**
 * Why a sign-in ended without a session (#2313). The server puts only the code in the address of
 * our sign-in page. The page shows the sentence for a code it knows, and nothing for any other.
 */
export const SIGN_IN_PATH = '/auth/sign-in';

const SIGN_IN_ERROR_MESSAGES = {
  sign_in_expired:
    'That sign-in is no longer valid, so please sign in again. If this happens again, allow cookies for this site.',
  sign_in_replaced:
    'You started another sign-in after this one, so finish that one or sign in again here.',
  sign_in_not_finished: 'Your sign-in was not finished, so please try again.',
  auth_failed: 'We could not sign you in, so please try again.',
} as const;

export type SignInErrorCode = keyof typeof SIGN_IN_ERROR_MESSAGES;

export const isSignInErrorCode = (code: string | null): code is SignInErrorCode =>
  Object.keys(SIGN_IN_ERROR_MESSAGES).some((known) => known === code);

export const signInErrorMessage = (code: string | null): string | null =>
  isSignInErrorCode(code) ? SIGN_IN_ERROR_MESSAGES[code] : null;

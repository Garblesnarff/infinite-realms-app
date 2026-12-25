import { Loader2 } from 'lucide-react';
import React, { useSyncExternalStore } from 'react';

import { authLoginUrl } from './auth-login-url';
import AuthPage from './AuthPage';

import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import {
  isSignInAgainOffered,
  SESSION_ENDED_MESSAGE,
  SIGN_IN_AGAIN_EVENT,
} from '@/services/auth/TokenService';

interface ProtectedRouteProps {
  children: React.ReactNode;
  /** Shown to a signed-out person in place of the plain sign-in page. It brings its own notice. */
  signIn?: React.ReactNode;
  /** Where "Sign in again" goes back to. Without it: the page that is open now. */
  returnTo?: string;
}

/** The outline button has no text color of its own: on the bar it was pale text on white. */
const BAR_BUTTON =
  'ml-3 border-amber-300/60 bg-transparent text-amber-100 hover:bg-amber-900 hover:text-amber-50';

/** Any request can meet the last refusal, and a token ends by the clock, so look each second. */
const eachSecond = (onChange: () => void): (() => void) => {
  const timer = setInterval(onChange, 1_000);
  return () => clearInterval(timer);
};

const ProtectedRoute: React.FC<ProtectedRouteProps> = ({ children, signIn, returnTo }) => {
  const {
    user,
    loading,
    sessionEnded,
    connectionError,
    refreshAuth,
    transientRefreshPaused,
    rearmTransientRefresh,
  } = useAuth();
  const offerSignIn = useSyncExternalStore(eachSecond, isSignInAgainOffered);

  // The stored session stays: a sign-in that is not finished loses nothing (#2313).
  const signInAgain = (): void => {
    window.dispatchEvent(new CustomEvent(SIGN_IN_AGAIN_EVENT));
    const { pathname, search, hash } = window.location;
    window.location.href = authLoginUrl(
      import.meta.env.VITE_API_URL || '',
      returnTo ?? `${pathname}${search}${hash}`,
    );
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="flex flex-col items-center space-y-4">
          <Loader2 className="h-8 w-8 animate-spin text-purple-600" />
          <p className="text-muted-foreground">Loading...</p>
        </div>
      </div>
    );
  }

  // #565: the auth backend could not be reached (e.g. mid deploy-swap). The
  // stored session is intact — offer a retry instead of the sign-in page.
  if (connectionError && !user) {
    return (
      <div className="min-h-screen flex items-center justify-center px-6">
        <div className="text-center max-w-md" role="alert">
          <h1 className="text-2xl font-bold mb-4">Connection issue</h1>
          <p className="text-muted-foreground mb-8">
            {offerSignIn
              ? 'We could not renew your sign-in. Try again, or sign in again. Your game is saved.'
              : "We couldn't reach the server. Your sign-in is still saved — please try again."}
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <Button onClick={() => void refreshAuth()}>Retry</Button>
            {offerSignIn && (
              <Button onClick={signInAgain} variant="outline">
                Sign in again
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    if (signIn) return <>{signIn}</>;
    return (
      <>
        {sessionEnded && (
          <div
            role="alert"
            className="border-b border-amber-400/40 bg-amber-950 px-4 py-3 text-center text-sm font-medium text-amber-100"
          >
            {SESSION_ENDED_MESSAGE}
          </div>
        )}
        <AuthPage />
      </>
    );
  }

  return (
    <>
      {(transientRefreshPaused || offerSignIn) && (
        <div
          role="status"
          className="border-b border-amber-400/40 bg-amber-950 px-4 py-3 text-center text-sm font-medium text-amber-100"
        >
          {offerSignIn
            ? 'We could not renew your sign-in. Your game is saved.'
            : 'Connection problem. Your sign-in is still saved.'}
          <Button
            onClick={() => rearmTransientRefresh()}
            variant="outline"
            size="sm"
            className={BAR_BUTTON}
          >
            Try again
          </Button>
          {offerSignIn && (
            <Button onClick={signInAgain} variant="outline" size="sm" className={BAR_BUTTON}>
              Sign in again
            </Button>
          )}
        </div>
      )}
      {children}
    </>
  );
};

export default ProtectedRoute;

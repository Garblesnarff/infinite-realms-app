/**
 * Our own sign-in page at a fixed address (#2313). The server sends every failed sign-in here with
 * a code and the page the person wanted. A person who is signed in already goes straight there.
 */
import { Helmet } from 'react-helmet-async';
import { Navigate, useSearchParams } from 'react-router-dom';

import AuthPage from './AuthPage';
import ProtectedRoute from './ProtectedRoute';
import { safeReturnTo } from './safe-return-to';
import { signInErrorMessage } from '../../../../shared/auth/sign-in-errors';

export default function SignInPage() {
  const [params] = useSearchParams();
  const returnTo = safeReturnTo(params.get('returnTo')) ?? '/app';

  return (
    <>
      <Helmet>
        <title>Sign in | Infinite Realms</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      <ProtectedRoute
        returnTo={returnTo}
        signIn={<AuthPage notice={signInErrorMessage(params.get('error'))} returnTo={returnTo} />}
      >
        <Navigate to={returnTo} replace />
      </ProtectedRoute>
    </>
  );
}

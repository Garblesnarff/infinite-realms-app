import { useEffect } from 'react';
import { HelmetProvider } from 'react-helmet-async';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Toaster } from 'sonner';

import { AuthProvider, useAuth } from './contexts/AuthContext';
import { CampaignProvider } from './contexts/CampaignContext';
import { CharacterProvider } from './contexts/CharacterContext';
import { useApplyReduceMotion } from './features/settings/useApplyReduceMotion';
import { useTableLook } from './features/settings/useTableLook';
import { useTelemetry } from './hooks/use-telemetry';
import { LEGAL_ROUTES } from './pages/legal/legal-routes';
import AppNotFound from './routes/AppNotFound';
import { ProtectedAppRoutes } from './routes/ProtectedAppRoutes';
import { lazyPage } from './routes/route-chunk-progress';
import { withRouteSuspense } from './routes/route-suspense';
import { RoutePendingIndicator } from './routes/RoutePendingIndicator';
import { installGlobalClientFailureReporting } from './services/client-failure-reporting';
import { isSignInErrorCode, SIGN_IN_PATH } from '../shared/auth/sign-in-errors';
import { planHasPaidFeatures } from '../shared/plan-features';
import { ErrorBoundary } from './shared/components/error/ErrorBoundary';

import { TooltipProvider } from '@/components/ui/tooltip';
import { Z_INDEX } from '@/constants/z-index';
import { TRPCProvider } from '@/infrastructure/api';

// Lazy load route page components for code splitting
const LaunchPage = lazyPage(() => import('./pages/LaunchPage'));
const CallbackPage = lazyPage(() => import('./features/auth/components/CallbackPage'));
const SignInPage = lazyPage(() => import('./features/auth/components/SignInPage'));
const TesterLoginPage = lazyPage(() => import('./features/auth/components/TesterLoginPage'));
const GameUIPreview = lazyPage(() => import('./pages/GameUIPreview'));
const BlogAdminLogin = lazyPage(() => import('./pages/BlogAdminLogin'));
const BlogAdmin = lazyPage(() => import('./pages/BlogAdmin'));
const BlogEditor = lazyPage(() => import('./pages/BlogEditor'));
const CampaignDetailPage = lazyPage(() => import('./pages/CampaignDetailPage'));
const ExploreGalleryPage = lazyPage(() => import('./pages/ExploreGalleryPage'));
const StarterCharacterSelectionPage = lazyPage(
  () => import('./pages/StarterCharacterSelectionPage'),
);
const PricingPage = lazyPage(() => import('./pages/PricingPage'));

/** `/?error=auth_failed` is where a failed sign-in ended before #2313. */
function LaunchRoute(): React.ReactElement {
  const { search } = useLocation();
  const error = new URLSearchParams(search).get('error');
  if (isSignInErrorCode(error)) return <Navigate to={`${SIGN_IN_PATH}?error=${error}`} replace />;
  return withRouteSuspense(<LaunchPage />);
}

function PricingRoute(): React.ReactElement {
  const { user, userPlan, loading, connectionError } = useAuth();
  // With no connection the session stays, so the reader has an account (#2393).
  if (!user && !loading && !connectionError) return <PricingPage />;
  if (!user || !userPlan) return <PricingPage viewer="unknown" />;
  if (userPlan === 'tester') return <PricingPage viewer="tester" />;
  return <PricingPage viewer={planHasPaidFeatures(userPlan) ? 'legend' : 'free'} />;
}
const PublicChroniclePage = lazyPage(() => import('./pages/PublicChroniclePage'));

/** Public route table. Exported so tests can render it under MemoryRouter. */
export function AppRoutes() {
  useTableLook();
  useApplyReduceMotion();
  return (
    <Routes>
      {/* Public preview of the navy+gold game UI overhaul (mock data) */}
      <Route path="/ui-preview" element={withRouteSuspense(<GameUIPreview />)} />

      {/* Beta Launch Page - new main entry point */}
      <Route path="/" element={<LaunchRoute />} />

      {/* OAuth callback route for WorkOS */}
      <Route path="/auth/callback" element={withRouteSuspense(<CallbackPage />)} />

      {/* Our own sign-in page, where a failed sign-in ends (#2313) */}
      <Route path={SIGN_IN_PATH} element={withRouteSuspense(<SignInPage />)} />

      {/* Hidden tester sign-in for allowlisted accounts (#1256). Not linked. */}
      <Route path="/auth/tester" element={withRouteSuspense(<TesterLoginPage />)} />

      {/* Pricing - the landing page's plans on their own URL (#227) */}
      <Route path="/pricing" element={withRouteSuspense(<PricingRoute />)} />

      {/* Explore Gallery - browse all starter campaigns */}
      <Route path="/explore" element={withRouteSuspense(<ExploreGalleryPage />)} />

      {/* Campaign Detail Page - public browse/explore route */}
      <Route path="/explore/:slug" element={withRouteSuspense(<CampaignDetailPage />)} />

      {/* Starter Character Selection - choose pre-built or custom character */}
      <Route
        path="/explore/:slug/choose-character"
        element={withRouteSuspense(<StarterCharacterSelectionPage />)}
      />

      <Route path="/chronicle/:token" element={withRouteSuspense(<PublicChroniclePage />)} />

      {/* Blog Admin Login (public - separate from WorkOS auth) */}
      <Route path="/admin/blog/login" element={withRouteSuspense(<BlogAdminLogin />)} />

      {/* Blog Admin Panel (separate auth from WorkOS) */}
      <Route path="/admin/blog" element={withRouteSuspense(<BlogAdmin />)} />
      <Route path="/admin/blog/edit/:id" element={withRouteSuspense(<BlogEditor />)} />
      <Route path="/admin/blog/new" element={withRouteSuspense(<BlogEditor />)} />

      {/* Public legal pages linked from the footer and waitlist form (#2258) */}
      {LEGAL_ROUTES.map(({ path, Component }) => (
        <Route key={path} path={path} element={withRouteSuspense(<Component />)} />
      ))}

      {/* Protected app routes */}
      <Route path="/app/*" element={<ProtectedAppRoutes />} />
      {/* /account without /app is a blank page; send it to the real route (#2343 C8). */}
      <Route path="/account" element={<Navigate to="/app/account" replace />} />
      {/* Unknown public URLs (#2706). /app/* has its own catch-all. */}
      <Route path="*" element={<AppNotFound homeTo="/" homeLabel="Home" />} />
    </Routes>
  );
}

/**
 * Main App component
 * Provides routing and global providers for the application
 */
function App() {
  // Enable global telemetry tracking with crash detection
  useTelemetry({
    enableCrashDetection: true,
  });

  // Report unhandled promise rejections to the server (#2515); React error
  // boundaries report themselves from `componentDidCatch`.
  useEffect(() => installGlobalClientFailureReporting(), []);

  return (
    <ErrorBoundary level="app">
      <HelmetProvider>
        <AuthProvider>
          <TRPCProvider>
            <CharacterProvider>
              <CampaignProvider>
                <TooltipProvider delayDuration={300}>
                  <Router
                    future={{
                      v7_startTransition: true,
                      v7_relativeSplatPath: true,
                    }}
                  >
                    <div className="min-h-screen">
                      {/* Skip to content for keyboard users */}
                      <a
                        href="#main-content"
                        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:bg-primary focus:text-primary-foreground focus:px-3 focus:py-2 focus:rounded"
                        style={{ zIndex: Z_INDEX.LOADING_OVERLAY }}
                      >
                        Skip to content
                      </a>
                      <RoutePendingIndicator />
                      <AppRoutes />
                      <Toaster />
                    </div>
                  </Router>
                </TooltipProvider>
              </CampaignProvider>
            </CharacterProvider>
          </TRPCProvider>
        </AuthProvider>
      </HelmetProvider>
    </ErrorBoundary>
  );
}

export default App;

/**
 * Explore Gallery Page - Browse All Starter Campaigns
 *
 * PURPOSE: Dedicated page for browsing all available pre-built starter campaigns
 * Route: /explore
 */

import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Sparkles } from 'lucide-react';
import React from 'react';
import { Helmet } from 'react-helmet-async';
import { Link, useSearchParams } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Z_INDEX } from '@/constants/z-index';
import { useAuth } from '@/contexts/AuthContext';
import { BoxedCampaign } from '@/features/campaigns/table/BoxedCampaign';
import { PublicExploreCard } from '@/features/explore/PublicExploreCard';
import { useStarterCampaigns } from '@/hooks/use-starter-campaigns';
import { userDataApi } from '@/services/user-data-api';

/**
 * Explore's own request bounds (#1776): a first try of 5 s, then a second of 4 s. Only this page
 * passes them; the other callers of useStarterCampaigns wait with no bound.
 */
export const EXPLORE_CAMPAIGN_ATTEMPT_TIMEOUTS_MS: readonly number[] = [5_000, 4_000];

/**
 * After this long without the list or an error, the page shows an error with Retry (#1776).
 * Set above the two bounded attempts (5 s + 4 s), so a slow second attempt is not cut short.
 */
export const EXPLORE_LOAD_DEADLINE_MS = 9_500;

/** The player came here to find an adventure for one of his heroes (#2326). */
const HeroSentence: React.FC<{ heroId: string }> = ({ heroId }) => {
  const { data: name } = useQuery({
    queryKey: ['characters', heroId, 'name'],
    queryFn: async () => ((await userDataApi.getCharacter(heroId)) as { name: string }).name,
  });
  return <>Choose an adventure for {name ?? 'your hero'}.</>;
};

/**
 * Logged out: the PublicExplore board (navy card). Signed in: the Campaigns board (boxed card, #1484).
 * The list is public, so it renders while auth is still checking (#1790). The boxed card fills in
 * only after auth resolves. A slow auth check must not hold the list or turn into a load error.
 */
export const ExploreGalleryPage: React.FC = () => {
  const { campaigns, isLoading, error, retry } = useStarterCampaigns({
    attemptTimeoutsMs: EXPLORE_CAMPAIGN_ATTEMPT_TIMEOUTS_MS,
  });
  const { user, loading: authLoading } = useAuth();
  const listReady = !isLoading;
  const showSignedIn = !authLoading && Boolean(user);
  const askedHeroId = useSearchParams()[0].get('hero');
  const heroId = showSignedIn ? askedHeroId : null;
  const [stalled, setStalled] = React.useState(false);
  React.useEffect(() => {
    setStalled(false);
    if (listReady) return undefined;
    const timer = window.setTimeout(() => setStalled(true), EXPLORE_LOAD_DEADLINE_MS);
    return () => window.clearTimeout(timer);
  }, [listReady, error]);
  const loadFailed = Boolean(error) || (stalled && !listReady);

  return (
    <>
      <Helmet>
        <title>Explore Adventures | Infinite Realms</title>
        <meta
          name="description"
          content="Browse ready-made D&D adventures. Pick a hero and start playing."
        />
        <meta property="og:title" content="Explore Adventures | Infinite Realms" />
        <meta
          property="og:description"
          content="Browse ready-made D&D adventures. Pick a hero and start playing."
        />
        <meta property="og:type" content="website" />
        <meta property="og:url" content="https://infiniterealms.app/explore" />
        {/* #355: every Helmet page redeclares the full tag set — react-helmet-async
            deletes managed (data-rh) tags it is not told to keep, so a partial set
            would wipe og:image / twitter cards set by index.html. */}
        <meta property="og:image" content="https://infiniterealms.app/og-image.png" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content="Explore Adventures | Infinite Realms" />
        <meta
          name="twitter:description"
          content="Browse ready-made D&D adventures. Pick a hero and start playing."
        />
        <meta name="twitter:image" content="https://infiniterealms.app/og-image.png" />
        {/* Canonical URL (#355) */}
        <link rel="canonical" href="https://infiniterealms.app/explore" />
      </Helmet>

      <div className="ir-table-walnut ir-app min-h-screen max-w-full overflow-x-hidden bg-background text-foreground">
        {/* Header: PublicExplore board (back link left, INFINITE REALMS wordmark right) */}
        <header
          className="sticky top-0 border-b border-[#d5b070]/20 bg-[#0a0f1c]/90 backdrop-blur-lg"
          style={{ zIndex: Z_INDEX.STICKY }}
        >
          <nav
            aria-label="Main"
            className="max-w-7xl mx-auto px-4 sm:px-6 min-h-14 py-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1"
          >
            <Link
              to="/"
              className="inline-flex min-h-11 items-center gap-2 text-[#eaeefa] no-underline"
            >
              <ArrowLeft className="h-[18px] w-[18px] text-[#d5b070]" aria-hidden="true" />
              Back to home
            </Link>
            <Link
              to="/"
              aria-label="Infinite Realms, home"
              className="flex min-h-11 items-center gap-3"
            >
              <Sparkles className="w-5 h-5 text-[#4fb6c4]" aria-hidden="true" />
              <span className="font-heading text-base tracking-[0.08em] text-[#eaeefa] sm:text-xl sm:tracking-[0.2em]">
                INFINITE <span className="text-[#d5b070]">REALMS</span>
              </span>
            </Link>
          </nav>
        </header>

        {/* Main Content */}
        <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-10">
          {/* Page Title (Table 12, PublicExplore board) */}
          <div className="mb-6 text-center sm:mb-10">
            <h1 className="font-heading text-[2rem] min-[700px]:text-[54px] font-bold leading-tight text-[#f3deb0] mb-3">
              Explore adventures
            </h1>
            <p className="mx-auto max-w-[640px] text-[17px] leading-relaxed text-[#aab3cc]">
              {heroId ? (
                <HeroSentence heroId={heroId} />
              ) : (
                'Ready-made adventures for one player and an AI Game Master. Pick a hero and play tonight.'
              )}
            </p>
          </div>

          {/* Loading State */}
          {!listReady && !loadFailed && (
            <div role="status" aria-label="Loading adventures">
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-[18px]">
                {[1, 2, 3].map((n) => (
                  <div
                    key={n}
                    className="grid grid-rows-[auto_1fr] rounded-[13px] border border-white/10 bg-[color:var(--infinite-surface)] overflow-hidden animate-pulse"
                  >
                    <div className="aspect-video bg-white/5" />
                    <div className="p-4 min-h-[9.5rem]">
                      {n === 1 && (
                        <p className="text-muted-foreground text-[15px]">Loading adventures…</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Error State */}
          {loadFailed && (
            <div
              role="alert"
              className="rounded-[10px] border border-[color:color-mix(in_srgb,var(--ir-hp-bad)_50%,transparent)] bg-[color:color-mix(in_srgb,var(--ir-hp-bad)_7%,transparent)] p-4"
            >
              <p className="font-semibold">We could not load the adventures.</p>
              <p className="text-sm text-muted-foreground mb-3">
                Check your connection and try again.
              </p>
              {/* A failed list retries the campaign request. A hung request with no error
                  cannot be retried from here: reload runs the page load again. */}
              <Button
                onClick={() => (error ? retry() : window.location.reload())}
                variant="outline"
              >
                Try again
              </Button>
            </div>
          )}

          {/* Empty State */}
          {listReady && !loadFailed && campaigns.length === 0 && (
            <div className="text-center py-16">
              <p className="text-muted-foreground text-lg mb-4">
                No adventures available yet. Check back soon!
              </p>
              <Link to="/">
                <Button variant="outline">Return Home</Button>
              </Link>

              <div className="mt-16 text-center border-t border-white/10 pt-12">
                <h2 className="font-heading text-2xl font-bold mb-4">
                  More Adventures Coming Soon
                </h2>
                <p className="text-muted-foreground max-w-2xl mx-auto">
                  More adventures are in the works, from epic fantasy to mysterious horror.
                </p>
              </div>
            </div>
          )}

          {/* Campaigns Grid */}
          {listReady && !loadFailed && campaigns.length > 0 && (
            <div className="grid grid-cols-1 gap-10 md:grid-cols-2 lg:grid-cols-3 lg:gap-10">
              {campaigns.map((campaign, index) =>
                showSignedIn ? (
                  <BoxedCampaign
                    key={campaign.id}
                    campaign={campaign}
                    isFirst={index === 0}
                    heroId={heroId}
                  />
                ) : (
                  <PublicExploreCard key={campaign.id} campaign={campaign} isFirst={index === 0} />
                ),
              )}
            </div>
          )}

          {listReady && !loadFailed && campaigns.length > 0 && (
            <p className="mt-10 text-center text-base text-muted-foreground">
              More adventures are on the way.
            </p>
          )}
        </main>

        {/* Footer */}
        <footer className="border-t border-white/10 py-8 mt-12">
          <div className="max-w-7xl mx-auto px-6 text-center">
            <p className="text-muted-foreground">
              &copy; {new Date().getFullYear()} Infinite Realms. All rights reserved.
            </p>
          </div>
        </footer>
      </div>
    </>
  );
};

export default ExploreGalleryPage;

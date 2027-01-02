import { useQuery } from '@tanstack/react-query';
import React from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';

import { HeroBrings } from './HeroBrings';
import { levelAdvice } from './level-advice';
import { newHeroHref, ownHeroHref } from './own-hero-links';
import { isAnotherAdventure } from '../../../shared/hero-adventure-rule';
import { isFinishedOneShotSession } from '../../../shared/one-shot-completion';

import type { SessionListApiRow } from '../../../shared/session-list-contract';
import type { StarterCampaign } from '@/hooks/use-starter-campaigns';

import { KeepHeroLegendNotice } from '@/components/character-creation/KeepHeroLegendNotice';
import { useAuth } from '@/contexts/AuthContext';
import { useCampaignsList } from '@/features/campaign/hooks/use-campaigns-list';
import {
  decidePairSessionStart,
  loadPairSessionStart,
  sessionStartGameTarget,
} from '@/features/session-start/session-start-decision';
import {
  otherActiveAdventures,
  sharedHeroWarning,
} from '@/features/session-start/two-adventures-warning';
import {
  existingCampaignId,
  useIsFreePlan,
} from '@/features/session-start/use-free-hero-adventures';
import logger from '@/lib/logger';
import { loadPlaythroughSessions } from '@/pages/saved-playthroughs';
import {
  resolveOrCreateStarterCampaign,
  starterCampaignLength,
} from '@/services/starter-campaign-bootstrap';
import { userDataApi } from '@/services/user-data-api';
import { raceLabel } from '@/utils/character/race-label';
import { isFallenCharacter } from '@/utils/character/vital-state';

interface Hero {
  id: string;
  name: string;
  race: string | null;
  subrace?: string | null;
  class: string | null;
  level: number;
  campaign_id: string | null;
  gold_pieces?: number | null;
  /** The premade that this hero is a copy of. */
  starter_template_id: string | null;
  character_stats?: Array<{ vital_state?: string | null }>;
}

/**
 * "Play with your own hero" on the page of a shipped adventure (#2326). The start is the start of a
 * premade: the player's copy of the campaign is found or made, and the game page opens the session.
 * Only the hero is not copied.
 */
export const OwnHeroStart: React.FC<{ starter: StarterCampaign }> = ({ starter }) => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const isFree = useIsFreePlan();
  const askedHeroId = searchParams.get('hero');
  const askedCampaignId = searchParams.get('campaignId');

  const roster = useQuery({
    queryKey: ['characters', 'account', user?.id],
    queryFn: async () => (await userDataApi.listCharacters()) as Hero[],
    enabled: Boolean(user?.id),
    // A hero can have died since the list was read, so an old list is not shown.
    refetchOnMount: 'always',
  });
  const { data: campaigns, isLoading: campaignsLoading } = useCampaignsList();
  const campaignId =
    askedCampaignId ?? campaigns?.find((campaign) => campaign.name === starter.title)?.id ?? null;
  const { data: sessions, isLoading: sessionsLoading } = useQuery({
    queryKey: ['campaign', campaignId, 'sessions', 'all'],
    queryFn: async () =>
      (await loadPlaythroughSessions(campaignId as string)) as SessionListApiRow[],
    enabled: Boolean(campaignId),
    refetchOnMount: 'always',
  });

  const [chosenId, setChosenId] = React.useState(askedHeroId);
  const [starting, setStarting] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  // The player who brings a hero sees the button for him, also on a phone.
  const showPanel = React.useCallback(
    (panel: HTMLDivElement | null) => {
      if (askedHeroId) panel?.scrollIntoView?.({ block: 'nearest' });
    },
    [askedHeroId],
  );

  const all = roster.data ?? [];
  const sessionsOf = (hero: Hero): SessionListApiRow[] =>
    sessions?.filter((session) => session.character_id === hero.id) ?? [];
  // Sessions that could not be read lock nobody: the server decides (#2314).
  const isLocked = (hero: Hero): boolean =>
    isFree &&
    (sessions !== undefined || !campaignId) &&
    isAnotherAdventure(
      {
        homeCampaignId: existingCampaignId(hero.campaign_id, campaigns),
        playedCampaignIds: sessionsOf(hero).map((session) => session.campaign_id),
      },
      campaignId ?? '',
    );
  // Also the heroes who were ready-made once: they are the ones that a new Legend knows (#2393).
  // The hero whose story runs here comes first: the button goes on with it, not into a second one.
  const playsHere = (hero: Hero): boolean => sessionsOf(hero).length > 0;
  const rank = (hero: Hero): number => {
    if (hero.id === askedHeroId) return 0;
    if (playsHere(hero)) return 1;
    return hero.starter_template_id ? 3 : 2;
  };
  const heroes = all.filter((hero) => !isFallenCharacter(hero)).sort((a, b) => rank(a) - rank(b));
  const homeOf = (hero: Hero): string | undefined =>
    campaigns?.find((campaign) => campaign.id === hero.campaign_id && campaign.id !== campaignId)
      ?.name;
  const open = heroes.filter((hero) => !isLocked(hero));
  // The hero that the player brings, when he cannot play here. No other hero takes his place unasked.
  const asked = all.find((hero) => hero.id === askedHeroId);
  let askedReason: string | null = null;
  if (askedHeroId && chosenId === askedHeroId) {
    if (!asked) askedReason = 'We could not find this hero.';
    else if (isFallenCharacter(asked)) askedReason = `${asked.name} has fallen.`;
    else if (isLocked(asked)) askedReason = `${asked.name} needs Legend to come here.`;
  }
  const chosen = askedReason ? undefined : (open.find((hero) => hero.id === chosenId) ?? open[0]);

  // #2328: check whether the chosen hero already has an active session in another adventure
  // so we can warn before starting and not claim they start rested.
  const { data: activeHeroSessions } = useQuery({
    queryKey: ['character', chosen?.id, 'active-sessions'],
    queryFn: async () =>
      (await userDataApi.listSessions({
        characterId: chosen?.id ?? '',
        status: 'active',
        limit: 20,
      })) as SessionListApiRow[],
    enabled: Boolean(user?.id && chosen?.id),
    refetchOnMount: 'always',
  });

  if (!roster.isFetchedAfterMount || campaignsLoading || sessionsLoading) {
    return <p role="status">Loading your heroes…</p>;
  }
  if (roster.isError) {
    return (
      <div role="alert">
        <p>We could not load your heroes.</p>
        <button type="button" className="min-h-11 underline" onClick={() => void roster.refetch()}>
          Try again
        </button>
      </div>
    );
  }

  const allFallen = heroes.length === 0 && all.length > 0;

  const played = chosen ? sessionsOf(chosen) : [];
  const decision = decidePairSessionStart(played, starter.id);
  const otherActive = chosen ? otherActiveAdventures(activeHeroSessions, campaignId) : [];
  const inOtherAdventure = decision.kind === 'create' && otherActive.length > 0;
  const otherAdventureName = inOtherAdventure
    ? (campaigns?.find((campaign) => campaign.id === otherActive[0].campaign_id)?.name ??
      otherActive[0].campaign_name ??
      null)
    : null;
  const finished =
    decision.kind === 'continue' &&
    played.some((session) =>
      isFinishedOneShotSession({
        status: session.status,
        campaignLength: starterCampaignLength(starter),
        summary: session.summary,
      }),
    );
  const label = chosen
    ? finished
      ? `See how the story of ${chosen.name} ended`
      : `${decision.kind === 'create' ? 'Play' : 'Continue'} as ${chosen.name}`
    : '';
  const advice =
    chosen && decision.kind === 'create'
      ? levelAdvice(chosen.name, chosen.level, starter.levelRange)
      : null;

  // #2344: said before the wizard, not after its 16 steps. The wizard makes heroes of level 1.
  const newHeroAdvice = advice ? null : levelAdvice('A new hero', 1, starter.levelRange);

  const play = async (hero: Hero): Promise<void> => {
    setStarting(true);
    setFailed(false);
    try {
      const id =
        askedCampaignId ??
        (await resolveOrCreateStarterCampaign(starter, userDataApi, (message) =>
          logger.info(message),
        ));
      const now = await loadPairSessionStart({
        campaignId: id,
        characterId: hero.id,
        fallbackStarterCampaignId: starter.id,
      });
      navigate(
        sessionStartGameTarget({ campaignId: id, characterId: hero.id, decision: now }) ??
          `/app/game/${id}?character=${hero.id}&starterCampaign=${encodeURIComponent(starter.id)}&new=true`,
      );
    } catch (error) {
      logger.error('Error starting with an own hero:', error);
      setFailed(true);
      setStarting(false);
    }
  };

  return (
    <div className="space-y-4">
      {isFree && (
        <KeepHeroLegendNotice goal={ownHeroHref(starter.slug, askedHeroId, askedCampaignId)} />
      )}
      {heroes.length > 0 && (
        <div
          role="group"
          aria-label="Your heroes"
          className="grid max-h-[360px] grid-cols-1 gap-3 overflow-y-auto px-1 pb-1 pt-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          {heroes.map((hero) => {
            const locked = isLocked(hero);
            return (
              <button
                key={hero.id}
                type="button"
                aria-pressed={hero.id === chosen?.id}
                disabled={locked || starting}
                onClick={() => setChosenId(hero.id)}
                className="ir-action-card min-h-11 min-w-0 rounded-lg p-3 text-left aria-pressed:ring-2 aria-pressed:ring-[#f6e3b8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f6e3b8] disabled:opacity-60"
              >
                <strong className="block break-words">{hero.name}</strong>
                <span className="block text-sm">
                  {[raceLabel(hero.race, hero.subrace), hero.class].filter(Boolean).join(' ')} ·
                  Level {hero.level}
                </span>
                {playsHere(hero) && <span className="block text-sm">Plays here</span>}
                {!playsHere(hero) && homeOf(hero) && (
                  <span className="block break-words text-sm">From {homeOf(hero)}</span>
                )}
                {locked && <span className="block text-sm">Needs Legend</span>}
              </button>
            );
          })}
        </div>
      )}
      {(chosen || askedReason || !isFree) && (
        <div ref={showPanel} className="ir-parchment scroll-mb-6 rounded p-4">
          {chosen ? (
            <>
              <h3 className="break-words text-xl font-bold">{chosen.name}</h3>
              <p>
                {[raceLabel(chosen.race, chosen.subrace), chosen.class].filter(Boolean).join(' ')} ·
                Level {chosen.level}
              </p>
              {decision.kind === 'create' && (
                <HeroBrings
                  key={chosen.id}
                  hero={chosen}
                  startsRested={
                    !inOtherAdventure &&
                    played.length === 0 &&
                    (sessions !== undefined || !campaignId)
                  }
                  levelRange={advice ? null : starter.levelRange}
                />
              )}
              {inOtherAdventure && (
                <p
                  data-testid="two-adventures-warning"
                  className="mt-2 rounded border border-amber-700/40 bg-amber-950/15 px-3 py-2 text-sm font-medium"
                >
                  {sharedHeroWarning(chosen.name, otherAdventureName)}
                </p>
              )}
              {advice && <p className="mt-2 font-semibold">{advice}</p>}
              {failed && (
                <p role="alert" className="mt-2">
                  We could not start the adventure. Nothing was lost. Try again.
                </p>
              )}
            </>
          ) : (
            <>
              <h3 className="break-words text-xl font-bold">
                {askedReason ??
                  (allFallen
                    ? 'All your heroes have fallen.'
                    : 'You have no hero of your own yet.')}
              </h3>
              <p>
                {open.length > 0
                  ? 'Choose another hero.'
                  : isFree
                    ? 'The ready-made heroes are free.'
                    : 'Make a new one, and come back here to play.'}
              </p>
            </>
          )}
          {!isFree && !chosen && newHeroAdvice && <p className="mt-2">{newHeroAdvice}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            {chosen && (
              <button
                type="button"
                className="ir-brass-btn ir-brass-sheen min-h-11 w-full min-w-11 rounded px-4 py-2 sm:w-auto"
                disabled={starting}
                onClick={() => void play(chosen)}
              >
                {starting ? 'Starting…' : label}
              </button>
            )}
            {!isFree && (
              <Link
                to={newHeroHref(starter.slug)}
                className={
                  chosen
                    ? 'inline-flex min-h-11 items-center !text-[#2a1a0c] underline'
                    : 'ir-brass-btn ir-brass-sheen inline-flex min-h-11 w-full items-center justify-center rounded px-4 sm:w-auto'
                }
              >
                Make a new hero
              </Link>
            )}
          </div>
          {/* Below the link: above the button it reads as a word about the chosen hero. */}
          {!isFree && chosen && newHeroAdvice && <p className="mt-1 text-sm">{newHeroAdvice}</p>}
        </div>
      )}
    </div>
  );
};

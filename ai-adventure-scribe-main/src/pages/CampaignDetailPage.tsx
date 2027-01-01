/**
 * Campaign Detail Page (#89)
 *
 * Starter campaign overview with the hero list inline: "Play as …" starts
 * the game in one click (resolve-or-create the campaign, seed the chosen
 * premade, navigate to the game). The retired /choose-character route
 * redirects here, to #heroes.
 *
 * Route: /explore/:slug
 */

import React from 'react';
import { Helmet } from 'react-helmet-async';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { collapsedStory, wholePremise } from './campaign-story-preview';
import { ContinueOrStartOverDialog } from './ContinueOrStartOverDialog';
import { SAVED_GAME_DIALOG } from './saved-game-dialog';
import {
  buildSavedPlaythroughs,
  loadPlaythroughCharacters,
  loadPlaythroughSessions,
  startablePlaythroughs,
} from './saved-playthroughs';
import { SavedPlaythroughList } from './SavedPlaythroughList';
import {
  computeServerArmorClass,
  withStartingPackageEquipped,
} from '../../shared/creation-armor-class';
import { computeMaxHitPointsForLevel } from '../../shared/level-1-hit-points';
import { STORY_TURNS_A_DAY } from '../../shared/plan-features';

import type { StarterCharacterTemplate } from '@/hooks/use-starter-character-templates';

import { CAMPAIGN_ARTWORK_PLACEHOLDER } from '@/components/campaigns/campaign-artwork';
import { StarterCharacterPortrait } from '@/components/campaigns/StarterCharacterPortrait';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAuth } from '@/contexts/AuthContext';
import { checkHeroName, heroEpithetName } from '@/data/hero-names';
import { ContinueStoryCard } from '@/features/campaign/components/list/ContinueStoryCard';
import { HeroFan, PlayOrStartOver } from '@/features/campaigns/table/HeroFan';
import { HeroNameField } from '@/features/campaigns/table/HeroNameField';
import { tableImageUrl } from '@/features/campaigns/table/image-url';
import { useTableLookActive } from '@/features/campaigns/table/useTableLookActive';
import { HeroChoice } from '@/features/own-hero/HeroChoice';
import { isFreePlan } from '@/features/session-start/use-free-hero-adventures';
import { useStarterCampaign } from '@/hooks/use-starter-campaigns';
import { useStarterCharacterTemplates } from '@/hooks/use-starter-character-templates';
import logger from '@/lib/logger';
import { fetchWhenIdle, loadGamePage } from '@/routes/early-code';
import {
  getAbilityScores,
  seedStarterCharacter,
  transformStarterEquipment,
} from '@/services/character/starter-character-seeding';
import { resolveOrCreateStarterCampaign } from '@/services/starter-campaign-bootstrap';
import { userDataApi } from '@/services/user-data-api';
import { previewCampaignOverview } from '@/utils/campaign/preview-campaign-overview';
import { formatStarterCampaignLength } from '@/utils/campaign/starter-campaign-length';
import { formatStarterLevelRange } from '@/utils/campaign/starter-level-range';
import { isDistinctSubtitle } from '@/utils/campaign/subtitle';

/** Session key for the hero a signed-out visitor picked before signing in. */
const PENDING_HERO_KEY = 'ir-pending-starter-hero';

/**
 * A pending hero older than this is dead: the sign-in round trip it was
 * stored for takes minutes, not a tab session. Without a TTL, a return that
 * never lands leaves the entry for the rest of the tab, and a later visit
 * to the same campaign while signed in would silently start a campaign and
 * a character with no click.
 * It lives as long as the sign-in that it waits for (`OAUTH_STATE_MAX_AGE_SECONDS` on the server):
 * a new player who waits for the code by email lost the chosen hero after ten minutes (#2320).
 */
const PENDING_HERO_TTL_MS = 30 * 60 * 1000;

/** A request error carrying an HTTP status (user-data-api errors do). */
function isUnauthorizedError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { status?: unknown }).status === 401;
}

/**
 * The HP/AC the in-game sheet will show for this template. HP and AC are
 * server-computed (#620), so this calls the same shared helpers over the
 * same seed inputs the server sees (ability scores, class, level, subclass
 * for Draconic, equipped kit) — never invented numbers.
 */
function templateVitals(template: StarterCharacterTemplate): { hp: number; ac: number } {
  const scores = getAbilityScores(template);
  const level = Math.max(1, template.level || 1);
  const draconicBloodline = template.subclass === 'Draconic Bloodline';
  const hp = computeMaxHitPointsForLevel(
    template.class,
    scores.constitution,
    template.subrace,
    level,
    { draconicBloodline },
  );
  const worn = withStartingPackageEquipped(
    transformStarterEquipment(template.equipment || []).map((item) => ({
      item_name: item.item_name,
      item_type: item.item_type,
      equipped: item.equipped,
    })),
  );
  const ac = computeServerArmorClass(
    template.class,
    {
      dexterity: scores.dexterity,
      constitution: scores.constitution,
      wisdom: scores.wisdom,
    },
    worn.map((item) => ({
      item_name: typeof item.item_name === 'string' ? item.item_name : null,
      item_type: typeof item.item_type === 'string' ? item.item_type : null,
      equipped: Boolean(item.equipped),
    })),
    undefined,
    draconicBloodline,
  );
  return { hp, ac };
}

interface HeroCardProps {
  template: StarterCharacterTemplate;
  isStarting: boolean;
  startDisabled: boolean;
  signedIn: boolean;
  canStartFresh: boolean;
  onPlay: (template: StarterCharacterTemplate, fresh?: boolean, heroName?: string) => void;
}

const HeroCard: React.FC<HeroCardProps> = ({
  template,
  isStarting,
  startDisabled,
  signedIn,
  canStartFresh,
  onPlay,
}) => {
  // #1741: the typed name; empty keeps the premade's title.
  const [heroName, setHeroName] = React.useState('');
  const nameCheck = checkHeroName(heroName, template.name);
  const nameOk = nameCheck.ok;
  const chosenName = nameCheck.ok && heroName.trim() !== '' ? nameCheck.name : undefined;
  // #1856: once a typed name is accepted, the play button names that hero.
  const playName = chosenName ?? template.name;
  // One template with an unresolvable class must not blank the page: the
  // vitals line degrades away and the hero stays startable (a start then
  // fails honestly on the server side, which throws for the same template).
  let vitals: { hp: number; ac: number } | null = null;
  try {
    vitals = templateVitals(template);
  } catch {
    vitals = null;
  }
  return (
    <article
      className={`grid grid-cols-[64px_minmax(0,1fr)] gap-3 p-3.5 rounded-[13px] border bg-[color:var(--infinite-surface)] ${
        isStarting ? 'border-infinite-gold shadow-glow-gold' : 'border-white/10'
      }`}
    >
      <StarterCharacterPortrait
        name={template.name}
        portraitUrl={template.portraitUrl}
        fallback={<span className="text-2xl text-muted-foreground">{template.name.charAt(0)}</span>}
        className="h-16 w-16 max-[700px]:h-12 max-[700px]:w-12 rounded-[10px] border border-infinite-gold/45"
      />
      <div className="min-w-0">
        <h3 className="text-base font-semibold text-foreground truncate">
          {heroEpithetName(nameCheck.ok ? nameCheck.name : template.name, template.name)}
        </h3>
        <p className="text-[13px] text-muted-foreground max-[700px]:text-sm">
          {template.race} {template.class} · Level {template.level}
        </p>
        {template.tagline && (
          <p className="text-sm text-muted-foreground max-[700px]:hidden">{template.tagline}</p>
        )}
        {vitals && (
          <p className="text-sm text-muted-foreground">
            Health (HP) <strong className="text-foreground">{vitals.hp}</strong> · Armor Class (AC){' '}
            <strong className="text-foreground">{vitals.ac}</strong>
          </p>
        )}
      </div>
      <div className="col-span-2 space-y-3">
        <HeroNameField
          hero={template}
          value={heroName}
          onChange={setHeroName}
          disabled={startDisabled}
          check={nameCheck}
        />
        <Button
          variant="ir-gold"
          disabled={startDisabled || !nameOk}
          onClick={(event) => {
            // Safari does not focus a clicked button; the #2118 dialog gives focus back to it.
            event.currentTarget.focus();
            onPlay(template, false, chosenName);
          }}
          className="w-full min-h-11"
        >
          {signedIn ? `Play as ${playName}` : `Sign in to play as ${playName}`}
        </Button>
        {signedIn && canStartFresh && (
          <Button
            variant="ghost"
            onClick={() => onPlay(template, true, chosenName)}
            disabled={startDisabled || !nameOk}
            className="w-full"
          >
            Start new session
          </Button>
        )}
        {signedIn && canStartFresh && <PlayOrStartOver playName={playName} />}
      </div>
    </article>
  );
};

const CampaignDetailPage: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { user, userPlan } = useAuth();
  const tableLook = useTableLookActive();
  const [searchParams] = useSearchParams();
  // The death screen's "Choose a new hero" names the campaign it came from.
  // Play in that campaign instead of resolving the starter by its title.
  const requestedCampaignId = searchParams.get('campaignId');
  const {
    campaign,
    isLoading: campaignLoading,
    error: campaignError,
    retry: retryCampaign,
  } = useStarterCampaign(slug);
  const {
    templates,
    isLoading: templatesLoading,
    error: templatesError,
    retry: retryTemplates,
  } = useStarterCharacterTemplates(campaign?.id);
  const [startingTemplate, setStartingTemplate] = React.useState<StarterCharacterTemplate | null>(
    null,
  );
  const [failedStart, setFailedStart] = React.useState<{
    template: StarterCharacterTemplate;
    fresh: boolean;
    heroName?: string;
  } | null>(null);
  // #2344: the button is at the end of a long section, so the page goes to the message.
  const showFailedStart = React.useCallback((message: HTMLDivElement | null) => {
    message?.scrollIntoView?.({ block: 'center' });
  }, []);
  const [sessionExpired, setSessionExpired] = React.useState(false);
  // The hero chosen before sign-in, after the return: shown on the page again, or not here any more.
  const [returned, setReturned] = React.useState<{
    slug?: string;
    hero: { id: string; name: string } | 'waits' | 'gone';
  } | null>(null);
  const returnedHero = returned?.slug === slug ? returned?.hero : undefined;
  // The hero's living games, waiting for the player to continue one or start over (#2118).
  const [resume, setResume] = React.useState<{
    rows: ReturnType<typeof buildSavedPlaythroughs>;
    template: StarterCharacterTemplate;
    heroName?: string;
    opener: HTMLElement | null;
  } | null>(null);
  const choices = resume && resume.rows.length > 1 ? resume.rows : null;
  const continuePrompt =
    resume && resume.rows.length === 1 ? { row: resume.rows[0], opener: resume.opener } : null;
  const [savedSessions, setSavedSessions] = React.useState<{
    key: string;
    campaignId: string;
    sessions: unknown[];
  } | null>(null);
  const saveLookupUserId = user?.id;
  const starterId = campaign?.id;
  const starterTitle = campaign?.title;
  const saveLookupKey = JSON.stringify([saveLookupUserId, starterId, requestedCampaignId]);
  const canChooseHero = templates.length > 0;
  // #2357: the player reads the page and picks a hero; the game's code (1.1 MB) comes meanwhile.
  React.useEffect(() => (canChooseHero ? fetchWhenIdle(loadGamePage) : undefined), [canChooseHero]);
  React.useEffect(() => {
    setSavedSessions(null);
    if (!saveLookupUserId || !starterTitle || !canChooseHero) return;
    let current = true;
    async function checkSavedGames(): Promise<void> {
      const campaignId =
        requestedCampaignId ??
        (await userDataApi.listCampaigns()).find((entry) => entry.name === starterTitle)?.id;
      if (!campaignId || !current) return;
      const sessions = await loadPlaythroughSessions(campaignId);
      if (current) setSavedSessions({ key: saveLookupKey, campaignId, sessions });
    }
    void checkSavedGames().catch((error) => {
      if (current) logger.warn('Could not check saved games', error);
    });
    return () => {
      current = false;
    };
  }, [saveLookupUserId, starterTitle, requestedCampaignId, saveLookupKey, canChooseHero]);

  const canStartFresh = (template: StarterCharacterTemplate): boolean =>
    Boolean(
      starterId &&
      savedSessions?.key === saveLookupKey &&
      buildSavedPlaythroughs({
        sessions: savedSessions.sessions,
        characters: [],
        starterCampaignId: starterId,
        starterTemplateId: template.id,
        heroName: template.name,
        campaignId: savedSessions.campaignId,
      }).length,
    );

  const [storyExpanded, setStoryExpanded] = React.useState(false);
  // #209: synchronous in-flight guard — the disabled button lags a render
  // behind, so a double-click would otherwise seed two characters.
  const startingRef = React.useRef(false);
  const originalBannerImage = campaign?.bannerImageUrl || campaign?.coverImageUrl || null;
  const campaignBannerImage = tableLook
    ? tableImageUrl(originalBannerImage, 1280, 520)
    : originalBannerImage;
  const [bannerImage, setBannerImage] = React.useState(
    campaignBannerImage || CAMPAIGN_ARTWORK_PLACEHOLDER,
  );
  const [artworkUnavailable, setArtworkUnavailable] = React.useState(!campaignBannerImage);
  // #2083: the overview's Core Premise line is the story only when the premise field is empty.
  const keepCorePremise = !campaign?.premise?.trim();
  const overviewPreview = campaign?.overview
    ? previewCampaignOverview(campaign.overview, 800, { keepCorePremise })
    : '';
  const overviewFull = campaign?.overview
    ? previewCampaignOverview(campaign.overview, Number.POSITIVE_INFINITY, { keepCorePremise })
    : '';

  React.useEffect(() => {
    setBannerImage(campaignBannerImage || CAMPAIGN_ARTWORK_PLACEHOLDER);
    setArtworkUnavailable(!campaignBannerImage);
  }, [campaignBannerImage]);

  React.useEffect(() => {
    setStoryExpanded(false);
    setResume(null);
  }, [slug]);

  const handleBannerImageError = (): void => {
    if (bannerImage === CAMPAIGN_ARTWORK_PLACEHOLDER) return;
    setBannerImage(CAMPAIGN_ARTWORK_PLACEHOLDER);
    setArtworkUnavailable(true);
  };

  /**
   * One-click start: resolve-or-create the campaign, seed the chosen
   * premade, navigate to the game. No toast in between. The two client
   * steps run in sequence as the ticket's first cut (no server "start
   * starter campaign" route exists yet).
   */
  const playAs = React.useCallback(
    async (template: StarterCharacterTemplate, fresh = false, heroName?: string): Promise<void> => {
      if (!user) {
        try {
          sessionStorage.setItem(
            PENDING_HERO_KEY,
            JSON.stringify({ slug, templateId: template.id, heroName, at: Date.now() }),
          );
        } catch {
          // Storage unavailable: sign-in still proceeds, auto-start just
          // cannot resume afterwards.
        }
        const apiUrl = import.meta.env?.VITE_API_URL || '';
        const query = requestedCampaignId
          ? `?campaignId=${encodeURIComponent(requestedCampaignId)}`
          : '';
        window.location.href = `${apiUrl}/v1/auth/login?returnTo=${encodeURIComponent(`/explore/${slug}${query}#heroes`)}`;
        return;
      }

      if (!campaign || startingRef.current) return;
      startingRef.current = true;
      // Read before the button is disabled, which drops its focus.
      const opener = document.activeElement as HTMLElement | null;
      setStartingTemplate(heroName ? { ...template, name: heroName } : template);
      setFailedStart(null);
      setSessionExpired(false);

      try {
        const campaignId =
          requestedCampaignId ??
          (await resolveOrCreateStarterCampaign(campaign, userDataApi, (message) =>
            logger.info(message),
          ));
        if (!fresh) {
          const sessions = await loadPlaythroughSessions(campaignId);
          const listed = {
            sessions,
            starterCampaignId: campaign.id,
            starterTemplateId: template.id,
            heroName: template.name,
            campaignId,
          };
          // #2015: a hero who finished the one-shot starts a new playthrough, not its end screen.
          // #2080: so does a fallen hero, not its death screen.
          let previous = await startablePlaythroughs(
            buildSavedPlaythroughs({ ...listed, characters: [] }),
          );
          if (previous.length > 1) {
            const startable = new Set(previous.map((row) => row.characterId));
            previous = buildSavedPlaythroughs({
              ...listed,
              characters: await loadPlaythroughCharacters(campaignId),
            }).filter((row) => startable.has(row.characterId));
          }
          if (previous.length > 0) {
            setResume({ rows: previous, template, heroName, opener });
            return;
          }
        }
        // #1741: the typed name goes on the player's copy only. The copy is a
        // spread of the template, so the shared template row is never changed.
        const seedTemplate = heroName ? { ...template, name: heroName } : template;
        const character = await seedStarterCharacter(seedTemplate, campaignId, (payload) =>
          userDataApi.createCharacter(payload),
        );
        // Same target the retired selection page used.
        navigate(
          `/app/game/${campaignId}?character=${character.id}&starterCampaign=${campaign.id}&new=true`,
        );
      } catch (err) {
        logger.error('Error starting adventure:', err);
        if (isUnauthorizedError(err)) {
          try {
            sessionStorage.setItem(
              PENDING_HERO_KEY,
              JSON.stringify({ slug, templateId: template.id, heroName, at: Date.now() }),
            );
          } catch {
            // Ignore: the sign-in banner still offers a manual retry.
          }
          setSessionExpired(true);
        } else {
          setFailedStart({ template, fresh, heroName });
        }
      } finally {
        startingRef.current = false;
        setStartingTemplate(null);
      }
    },
    [campaign, navigate, requestedCampaignId, slug, user],
  );

  const continueGame = (choice: { campaignId: string; characterId: string }): void => {
    if (!campaign) return;
    setResume(null);
    navigate(
      `/app/game/${choice.campaignId}?character=${choice.characterId}&starterCampaign=${campaign.id}`,
    );
  };

  const startOver = (): void => {
    if (!resume) return;
    setResume(null);
    void playAs(resume.template, true, resume.heroName);
  };

  const playAsRef = React.useRef(playAs);
  playAsRef.current = playAs;

  // #1122: the pending hero is a promise made for one trip, the sign-in round
  // trip. Only the auth callback's navigation back here carries
  // `state.authReturn` (CallbackPage). The marker belongs to that one
  // navigation, not to the mount (the route has no key, so an in-app link to
  // the same slug keeps this component mounted):
  // - On the return, the marker is read and cleared from history at once
  //   (replace, state null), so back/forward/reload of that entry cannot
  //   re-arm it. The replaced entry's key is then the return visit's key.
  // - Any other navigation (a link, a reload, back/forward) ends the return
  //   visit and drops a leftover entry instead of starting a campaign the
  //   player did not just ask for.
  // - The return visit resumes the pending hero at most once.
  const location = useLocation();
  const returnVisitKeyRef = React.useRef<string | null>(null);
  const clearingMarkerRef = React.useRef(false);
  React.useEffect(() => {
    if ((location.state as { authReturn?: unknown } | null)?.authReturn === true) {
      clearingMarkerRef.current = true;
      navigate(`${location.pathname}${location.search}${location.hash}`, {
        replace: true,
        state: null,
      });
      return;
    }
    if (clearingMarkerRef.current) {
      clearingMarkerRef.current = false;
      returnVisitKeyRef.current = location.key;
      return;
    }
    returnVisitKeyRef.current = null;
    setReturned(null);
    try {
      sessionStorage.removeItem(PENDING_HERO_KEY);
    } catch {
      // Storage unavailable: there is no entry to drop either.
    }
    // location.key changes on every navigation, including a same-path one.
  }, [location.key, location.pathname, location.search, location.hash, location.state, navigate]);

  // Continue the start automatically when a signed-out visitor comes back
  // from sign-in with a pending hero for this campaign. The pending hero
  // survives a failed templates fetch (the retry can still resume it); it
  // is only dropped once the templates load cleanly and the hero is not
  // among them, i.e. genuinely gone rather than transiently missing.
  React.useEffect(() => {
    if (returnVisitKeyRef.current === null || returnVisitKeyRef.current !== location.key) return;
    if (!user || !campaign || templatesLoading) return;
    let pending: unknown = null;
    try {
      pending = JSON.parse(sessionStorage.getItem(PENDING_HERO_KEY) ?? 'null');
    } catch {
      pending = null;
    }
    if (!pending || typeof pending !== 'object') return;
    const {
      slug: pendingSlug,
      templateId,
      heroName: pendingName,
      at,
    } = pending as {
      slug?: unknown;
      templateId?: unknown;
      heroName?: unknown;
      at?: unknown;
    };
    if (pendingSlug !== slug) return;
    // Stale first, before the templates-error early return: a dead entry is
    // removed even when the heroes fetch is failing. An entry without a
    // timestamp is treated as stale (this build always writes one).
    if (typeof at !== 'number' || Date.now() - at > PENDING_HERO_TTL_MS) {
      sessionStorage.removeItem(PENDING_HERO_KEY);
      returnVisitKeyRef.current = null;
      return;
    }
    if (templatesError) {
      setReturned({ slug, hero: 'waits' });
      return;
    }
    const template = templates.find((candidate) => candidate.id === templateId);
    sessionStorage.removeItem(PENDING_HERO_KEY);
    // Resumed (or found gone) once: an entry the start re-arms (a 401 inside
    // playAs) waits for the next return, never for this visit's next render.
    returnVisitKeyRef.current = null;
    if (template) {
      const resumedName =
        typeof pendingName === 'string' ? checkHeroName(pendingName, template.name) : null;
      const heroName = resumedName?.ok && pendingName !== '' ? resumedName.name : undefined;
      setReturned({ slug, hero: { id: template.id, name: heroName ?? '' } });
      void playAsRef.current(template, false, heroName);
    } else {
      setReturned({ slug, hero: 'gone' });
    }
  }, [user, campaign, templatesLoading, templatesError, templates, slug, location.key]);

  // A sign-in by any path clears a stale session-expired banner and refetches
  // the heroes, so a signed-in user never stares at "Your sign-in has
  // expired." after re-authenticating. A sign-out clears the banner too.
  const userId = user?.id ?? null;
  // undefined = not observed yet: the first run only records, so an
  // already-signed-in mount does not refetch heroes it just loaded.
  const prevUserIdRef = React.useRef<string | null | undefined>(undefined);
  React.useEffect(() => {
    const prevUserId = prevUserIdRef.current;
    prevUserIdRef.current = userId;
    if (prevUserId === undefined || prevUserId === userId) return;
    setSessionExpired(false);
    if (prevUserId === null && userId !== null) retryTemplates();
  }, [userId, retryTemplates]);

  // The retired /choose-character route redirects here with #heroes; scroll
  // to the section once the campaign (and therefore the section) exists.
  React.useEffect(() => {
    if (campaign && window.location.hash === '#heroes') {
      document.getElementById('heroes')?.scrollIntoView();
    }
  }, [campaign]);

  const handleSignIn = React.useCallback((): void => {
    const apiUrl = import.meta.env?.VITE_API_URL || '';
    window.location.href = `${apiUrl}/v1/auth/login?returnTo=${encodeURIComponent(`/explore/${slug}${location.search}#heroes`)}`;
  }, [slug, location.search]);

  const showSessionExpired =
    sessionExpired || (templatesError !== null && isUnauthorizedError(templatesError));
  const showTemplatesError = templatesError !== null && !isUnauthorizedError(templatesError);

  // Loading state
  if (campaignLoading) {
    return (
      <div className="ir-app min-h-screen bg-background">
        <div className="max-w-4xl mx-auto px-6 py-12">
          <div className="h-[50vh] bg-white/10 animate-pulse rounded-[13px]" />
          <div className="h-12 bg-white/10 rounded animate-pulse mb-4 mt-8" />
          <div className="h-6 bg-white/10 rounded animate-pulse w-2/3" />
        </div>
      </div>
    );
  }

  // Error or not found
  if (campaignError || !campaign) {
    return (
      <div className="ir-app min-h-screen bg-background flex items-center justify-center">
        <div className="text-center px-6">
          <h1 className="text-4xl font-bold text-foreground mb-4">
            {campaignError ? 'Could not load this campaign' : 'Campaign not found'}
          </h1>
          {campaignError ? (
            <div role="alert" className="mb-8">
              <p className="text-muted-foreground mb-4">Check your connection and try again.</p>
              <Button variant="ir-gold" onClick={retryCampaign}>
                Try again
              </Button>
            </div>
          ) : (
            <p className="text-muted-foreground mb-8">
              The campaign you&apos;re looking for doesn&apos;t exist or isn&apos;t available yet.
            </p>
          )}
          <Link to="/explore" className="text-infinite-gold underline">
            All campaigns
          </Link>
        </div>
      </div>
    );
  }

  // The level segment is omitted when the campaign declares no range: the
  // old page omitted it too, and asserting Level 1 for a range-less campaign
  // would fabricate a fact. (The ticket's "Level 1" is the level-1 case.)
  // Same for difficulty and sessions: a missing field is omitted, never
  // invented. Sessions keep the #829 one-shot override from the overview.
  const difficultyRaw = campaign.difficulty?.trim() ?? '';
  const difficultyLabel = difficultyRaw
    ? difficultyRaw
        .split('-')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ')
    : '';
  const isHard = difficultyRaw.toLowerCase() === 'hard';
  // PublicCampaign board: genre chips in white, difficulty in red when Hard,
  // level and length in gold.
  const chips: Array<{ label: string; color: string }> = campaign.genre
    .filter((genre) => genre.trim() !== '')
    .map((genre) => ({ label: genre.trim(), color: '#eaeefa' }));
  if (difficultyLabel)
    chips.push({ label: difficultyLabel, color: isHard ? '#ef8a8a' : '#f3deb0' });
  if (campaign.levelRange) {
    chips.push({
      label: `Level ${formatStarterLevelRange(campaign.levelRange)}`,
      color: '#f3deb0',
    });
  }
  const sessionsLabel =
    formatStarterCampaignLength(campaign.overview) ??
    (campaign.estimatedSessions === '1'
      ? '1 session'
      : campaign.estimatedSessions
        ? `${campaign.estimatedSessions} sessions`
        : null);
  if (sessionsLabel) chips.push({ label: sessionsLabel, color: '#f3deb0' });
  // The board's line under the title: "Terrifying · Claustrophobic · Sanity-breaking".
  const toneLine = campaign.tone
    .slice(0, 3)
    .map((tone) => tone.trim())
    .filter(Boolean)
    .map((tone) => tone.charAt(0).toUpperCase() + tone.slice(1))
    .join(' · ');

  const premise = campaign.premise ? wholePremise(campaign.premise) : '';
  const pageTitle =
    typeof campaign.title === 'string' && campaign.title.trim()
      ? `${campaign.title.trim()} | Infinite Realms`
      : 'Infinite Realms';
  // Collapsed: capped preview cut at a sentence end. Expanded: uncapped plain-text
  // narrative, so Read more reveals the whole stored story.
  let overviewStory = '';
  if (storyExpanded) {
    overviewStory = overviewFull;
  } else if (overviewPreview) {
    overviewStory = collapsedStory(overviewPreview);
  }
  // #2083: with no Core Premise line the ingest takes the premise from the overview's first
  // paragraph (The Eternal Feast), so the story already starts with it. Show it one time.
  const comparable = (text: string): string =>
    text
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/ ?(\.{3}|…)$/, '');
  const storyRepeatsPremise =
    Boolean(premise) && comparable(overviewFull).startsWith(comparable(premise));
  const hasStory = Boolean(premise || overviewStory);

  return (
    <div className="ir-app min-h-screen bg-background">
      <Helmet>
        <title>{pageTitle}</title>
        <meta name="description" content={campaign.premise} />
        <meta property="og:title" content={pageTitle} />
        <meta property="og:description" content={campaign.premise} />
        {/* #355: declare the full tag set — react-helmet-async deletes managed
            (data-rh) tags a page does not redeclare, so a partial set would wipe
            the static og:image / twitter cards from index.html. */}
        <meta property="og:type" content="website" />
        <meta property="og:url" content={`https://infiniterealms.app/explore/${slug}`} />
        <meta
          property="og:image"
          content={campaign.coverImageUrl ?? 'https://infiniterealms.app/og-image.png'}
        />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={pageTitle} />
        <meta name="twitter:description" content={campaign.premise} />
        <meta
          name="twitter:image"
          content={campaign.coverImageUrl ?? 'https://infiniterealms.app/og-image.png'}
        />
      </Helmet>

      {/* Banner (PublicCampaign board): the art fills the right of a 470 px band and
          fades into the navy on its left; chips, title and tone sit over the dark side.
          Under lg the art is a strip above the title instead. */}
      <header
        data-testid="campaign-banner"
        className="relative overflow-hidden bg-[linear-gradient(90deg,#070b14_0%,#0c1220_100%)] lg:min-h-[470px]"
      >
        <div className="relative h-56 w-full [mask-image:linear-gradient(180deg,#000_55%,transparent)] sm:h-72 lg:absolute lg:inset-y-0 lg:right-0 lg:h-auto lg:w-[60%] lg:[mask-image:linear-gradient(90deg,transparent_0%,#000_45%)]">
          <img
            src={bannerImage}
            alt={
              artworkUnavailable
                ? `${campaign.title} artwork coming soon`
                : `${campaign.title} artwork`
            }
            onError={handleBannerImageError}
            className="block h-full w-full object-cover object-[50%_38%]"
          />
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 hidden h-[120px] bg-[linear-gradient(180deg,transparent,#070b14)] lg:block"
        />
        {/* Back link + step hint. On a phone they sit over the top of the art strip. */}
        <div className="absolute inset-x-0 top-0 lg:relative">
          <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-6 pt-3.5">
            <Link
              to="/explore"
              className="inline-flex min-h-11 items-center gap-2 rounded-[10px] bg-[rgba(7,11,20,0.7)] px-3.5 text-base text-[#eaeefa] hover:underline"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  d="M20 12H5M11 6l-6 6 6 6"
                  fill="none"
                  stroke="#d5b070"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              All campaigns
            </Link>
            <p className="rounded-[10px] bg-[rgba(7,11,20,0.7)] px-3 py-1.5 text-[13px] text-[#d4dbef] max-[700px]:text-sm">
              1 Campaign › <strong className="text-[#eaeefa]">2 Hero</strong> › 3 Play
            </p>
          </div>
        </div>
        <div className="relative mx-auto max-w-4xl px-6 pb-10 pt-2 lg:pb-16 lg:pt-[88px]">
          <div className="max-w-[780px]">
            {chips.length > 0 && (
              <ul aria-label="About this campaign" className="flex flex-wrap gap-2">
                {chips.map((chip) => (
                  <li
                    key={chip.label}
                    className="rounded-full border bg-[#070b14] px-3 py-[5px] text-xs font-bold uppercase tracking-[0.06em] max-[700px]:text-sm"
                    style={{ borderColor: chip.color, color: chip.color }}
                  >
                    {chip.label}
                  </li>
                ))}
              </ul>
            )}
            <h1 className="mt-[18px] font-heading text-[40px] font-black leading-[1.04] tracking-[0.01em] text-[#f3deb0] sm:text-[52px] lg:text-[66px]">
              {campaign.title}
            </h1>
            {toneLine && <p className="mt-3.5 text-xl text-[#d4dbef]">{toneLine}</p>}
            {/* The tagline is a second line only when it says something the title does not (#1672). */}
            {isDistinctSubtitle(campaign.title, campaign.tagline) && (
              <p className="mt-2 line-clamp-3 text-lg text-[#d4dbef]">{campaign.tagline}</p>
            )}
          </div>
        </div>
      </header>

      <div className="max-w-4xl mx-auto px-6 py-8">
        {/* The story: Read more / Show less (PublicCampaign board). Story as
            plain text, cut at a sentence end. Hidden when there is no story
            (#2281). */}
        {hasStory && (
          <section className="mb-12" aria-labelledby="campaign-story">
            <h2 id="campaign-story" className="font-heading text-xl text-infinite-gold">
              The story
            </h2>
            <div className="mt-3 space-y-4 text-muted-foreground leading-relaxed">
              {premise && !storyRepeatsPremise && <p className="whitespace-pre-line">{premise}</p>}
              {overviewStory && <p className="whitespace-pre-line">{overviewStory}</p>}
            </div>
            {/* With no overview text the premise is the whole story: nothing more to show. */}
            {overviewFull && (
              <button
                type="button"
                aria-expanded={storyExpanded}
                onClick={() => setStoryExpanded((value) => !value)}
                className="mt-2 inline-flex min-h-11 items-center font-bold text-infinite-gold hover:underline"
              >
                {storyExpanded ? 'Show less' : 'Read more'}
              </button>
            )}
          </section>
        )}

        {isHard && (
          <div className="mb-12 rounded-[13px] border border-white/10 bg-[color:var(--infinite-surface)] p-4">
            <p className="text-muted-foreground leading-relaxed">
              Hard difficulty: difficulty targets (DC) and enemy defense numbers (AC) start hidden.
              You can show them in Settings → Table.
            </p>
          </div>
        )}

        {/* Heroes */}
        {/* No scroll anchor: a "Continue your story" card that comes late pushed itself out of view. */}
        <section id="heroes" className="mb-12 [overflow-anchor:none]">
          {/* In this section, because the way back from the game lands on it (#2402). */}
          {user && <ContinueStoryCard adventure={campaign} />}
          <h2 className="font-heading text-xl text-infinite-gold mb-1">Choose your hero</h2>
          <p className="mb-4 text-[13px] text-muted-foreground max-[700px]:text-sm">
            You can view your hero’s full stats, abilities, and gear after you start.
          </p>
          {/* Said before he starts, not at the last turn (#2393). */}
          {(!user || isFreePlan(userPlan)) && (
            <p className="mb-4 text-[15px] text-[#d4dbef]">
              Free: up to {STORY_TURNS_A_DAY.free} story turns a day. You can go on tomorrow, right
              where you stopped.
            </p>
          )}

          {templatesLoading ? (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4" aria-busy="true">
              {[0, 1, 2].map((index) => (
                <div
                  key={index}
                  className="p-3.5 rounded-[13px] border border-white/10 bg-[color:var(--infinite-surface)] animate-pulse"
                >
                  <div className="grid grid-cols-[64px_minmax(0,1fr)] gap-3">
                    <div className="h-16 w-16 rounded-[10px] bg-white/10" />
                    <div className="space-y-2">
                      <div className="h-4 bg-white/10 rounded w-2/3" />
                      <div className="h-3 bg-white/10 rounded w-1/2" />
                      <div className="h-3 bg-white/10 rounded w-3/4" />
                      <div className="h-3 bg-white/10 rounded w-1/3" />
                    </div>
                  </div>
                  <div className="h-11 bg-white/10 rounded mt-3" />
                </div>
              ))}
            </div>
          ) : showSessionExpired ? (
            <div
              role="alert"
              className="rounded-[13px] border border-infinite-gold/50 bg-infinite-gold/[.07] p-4"
            >
              <p className="font-semibold text-foreground">Your sign-in has expired.</p>
              <p className="text-sm text-muted-foreground mt-1">Sign in again to pick a hero.</p>
              {/* #1122: the return is real now (login carries returnTo; the callback comes back here). */}
              <p className="text-sm text-muted-foreground">You come back to this page.</p>
              <Button variant="ir-gold" onClick={handleSignIn} className="mt-3 min-h-11">
                Sign in
              </Button>
            </div>
          ) : showTemplatesError ? (
            <div
              role="alert"
              className="rounded-[13px] border border-[color:color-mix(in_srgb,var(--ir-hp-bad)_50%,transparent)] bg-[color:color-mix(in_srgb,var(--ir-hp-bad)_7%,transparent)] p-4"
            >
              <p className="font-semibold text-foreground">We could not load the heroes.</p>
              <p className="text-sm text-muted-foreground mt-1">
                {returnedHero === 'waits'
                  ? 'The hero you chose is kept. Try again to start your adventure.'
                  : 'Try again. If it keeps failing, pick another campaign.'}
              </p>
              <Button variant="ir-gold" onClick={retryTemplates} className="mt-3 min-h-11">
                Try again
              </Button>
            </div>
          ) : templates.length === 0 ? (
            <div className="rounded-[13px] border border-white/10 bg-[color:var(--infinite-surface)] p-6 text-center">
              <p className="font-semibold text-foreground">
                Heroes for this campaign are not ready yet.
              </p>
              <p className="text-sm text-muted-foreground mt-1">Try one of the other campaigns.</p>
              <Link to="/explore">
                <Button variant="ir-gold" className="mt-3 min-h-11">
                  All campaigns
                </Button>
              </Link>
            </div>
          ) : (
            <>
              {failedStart && (
                <div
                  ref={showFailedStart}
                  role="alert"
                  className="rounded-[13px] border border-[color:color-mix(in_srgb,var(--ir-hp-bad)_50%,transparent)] bg-[color:color-mix(in_srgb,var(--ir-hp-bad)_7%,transparent)] p-4 mb-4"
                >
                  <p className="font-semibold text-foreground">We could not start the adventure.</p>
                  <p className="text-sm text-muted-foreground mt-1">Nothing was lost. Try again.</p>
                  <Button
                    variant="ir-gold"
                    onClick={() =>
                      void playAs(failedStart.template, failedStart.fresh, failedStart.heroName)
                    }
                    className="mt-3 min-h-11"
                  >
                    Try again
                  </Button>
                </div>
              )}
              {returnedHero === 'gone' && (
                <p role="status" className="mb-4 font-semibold text-foreground">
                  The hero you chose is not in this adventure any more. Choose another hero.
                </p>
              )}
              <HeroChoice starter={campaign} signedIn={Boolean(user)}>
                {tableLook ? (
                  <HeroFan
                    key={typeof returnedHero === 'object' ? returnedHero.id : 'first'}
                    chosen={typeof returnedHero === 'object' ? returnedHero : null}
                    vitals={templateVitals}
                    templates={templates}
                    disabled={startingTemplate !== null}
                    signedIn={Boolean(user)}
                    canStartFresh={canStartFresh}
                    onPlay={(candidate, fresh, heroName) => void playAs(candidate, fresh, heroName)}
                  />
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    {templates.map((template) => (
                      <HeroCard
                        key={template.id}
                        template={template}
                        isStarting={startingTemplate?.id === template.id}
                        startDisabled={startingTemplate !== null}
                        signedIn={Boolean(user)}
                        canStartFresh={canStartFresh(template)}
                        onPlay={(candidate, fresh, heroName) =>
                          void playAs(candidate, fresh, heroName)
                        }
                      />
                    ))}
                  </div>
                )}
              </HeroChoice>
            </>
          )}
        </section>
      </div>

      {/* Footer */}
      <footer className="border-t border-[rgba(213,176,112,0.18)] py-2.5">
        <p className="max-w-4xl mx-auto px-6 text-center text-sm text-[#8f9ab8]">
          © {new Date().getFullYear()}{' '}
          <Link
            to="/"
            className="inline-flex min-h-11 items-center hover:text-infinite-gold transition-colors"
          >
            Infinite Realms
          </Link>
          . All rights reserved.
        </p>
      </footer>

      <Dialog
        open={choices !== null}
        onOpenChange={(open) => {
          if (!open) setResume(null);
        }}
      >
        <DialogContent {...SAVED_GAME_DIALOG}>
          <DialogHeader className="px-10 sm:pl-0">
            <DialogTitle>Choose a saved playthrough</DialogTitle>
            <DialogDescription>
              You have more than one saved game with this hero. Choose which one to continue, or
              start a new session. Your old games are kept.
            </DialogDescription>
          </DialogHeader>
          {choices ? (
            <>
              <SavedPlaythroughList rows={choices} onChoose={continueGame} />
              <Button
                type="button"
                variant="ghost"
                className="min-h-11 shrink-0"
                onClick={startOver}
              >
                Start new session
              </Button>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <ContinueOrStartOverDialog
        prompt={continuePrompt}
        onContinue={() => continuePrompt && continueGame(continuePrompt.row)}
        onStartOver={startOver}
        onClose={() => setResume(null)}
      />

      {/* Starting overlay */}
      {startingTemplate && (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-[rgb(4,7,13)]"
        >
          <div className="flex gap-2" aria-hidden="true">
            <span className="h-2.5 w-2.5 rounded-full bg-infinite-gold animate-bounce" />
            <span className="h-2.5 w-2.5 rounded-full bg-infinite-gold animate-bounce [animation-delay:150ms]" />
            <span className="h-2.5 w-2.5 rounded-full bg-infinite-gold animate-bounce [animation-delay:300ms]" />
          </div>
          <p className="font-heading text-xl text-infinite-gold">Starting your adventure</p>
          <p className="text-sm text-muted-foreground">
            Setting up {campaign.title} for {startingTemplate.name}…
          </p>
        </div>
      )}
    </div>
  );
};

export default CampaignDetailPage;

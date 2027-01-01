/* eslint-disable max-lines */
import React, { useState, useCallback, useEffect } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';

import { GameLoadingOverlay, GameLayout } from './game-content';
import { CampaignCompleteEndState } from './game-content/CompletionScreen';
import { buildChooseHeroHref, FallenEndState, FallenStoryLog } from './game-content/DeathScreen';
import { EndedSessionChoice } from './game-content/EndedSessionChoice';
import { SessionRestPrompt } from './game-content/SessionRestPrompt';
import { useGameRails } from './game-content/use-game-rails';
import { useSessionRestGate } from './game-content/use-session-rest-gate';
import { useSessionVitalGate } from './game-content/use-session-vital-gate';
import GameProviders from './GameProviders';
import { MissingGameTargetPanel } from './MissingGameTargetPanel';
import { useGameData } from './useGameData';
import { HERO_FALLEN } from '../../../../../shared/hero-fallen';

import type { SpellCastHandlerRef } from './spell-cast-handler';
import type { ExtendedGameSession, SessionStateUpdater } from '@/hooks/game-session/session-utils';
import type { ChatMessage } from '@/types/game';

import { KeepHeroLegendNotice } from '@/components/character-creation/KeepHeroLegendNotice';
import { Button } from '@/components/ui/button';
import { useCampaign } from '@/contexts/CampaignContext';
import { useCharacter } from '@/contexts/CharacterContext';
import { useCombat } from '@/contexts/CombatContext';
import { useMemoryContext } from '@/contexts/MemoryContext';
import { useMessageContext } from '@/contexts/MessageContext';
import { useDeferredCombatSummary } from '@/features/game-session/hooks/use-deferred-combat-summary';
import { usePublishShowTargetNumbers } from '@/features/game-session/hooks/use-publish-show-target-numbers';
import { useGoneSessionId } from '@/hooks/gone-session';
import { useCombatAIIntegration } from '@/hooks/use-combat-ai-integration';
import { useGameSession } from '@/hooks/use-game-session';
import { useInitialGreeting } from '@/hooks/use-initial-greeting';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { useOpeningSave } from '@/hooks/use-opening-save';
import { useStaleClientCheck } from '@/hooks/use-stale-client-check';
import { useStarterCampaigns } from '@/hooks/use-starter-campaigns';
import logger from '@/lib/logger';
import { setActiveClientFailureSessionId } from '@/services/client-failure-reporting';
import { userDataApi } from '@/services/user-data-api';
import { handleAsyncError } from '@/utils/error-handler';
import { hasStarterPlaythroughSignal } from '@/utils/starter-playthrough';

type GameAIResponse = ChatMessage;

/**
 * GameContent Component
 *
 * Main component for the game interface. Handles data loading, session management,
 * and provides context providers. Delegates UI rendering to GameLayout sub-component.
 */
const GameContent: React.FC = () => {
  const { id: campaignIdFromParams } = useParams<{ id: string }>();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const characterIdFromParams = searchParams.get('character');
  const forceNew = searchParams.get('new') === 'true';
  const specificSessionId = searchParams.get('session') || undefined;
  const starterCampaignIdFromParams = searchParams.get('starterCampaign') || undefined;
  // #1669: "Start new session" was chosen on the choice screen; the game load creates the continuation.
  const continueNew = searchParams.get('continue') === '1';
  // #1703: End session navigates to this same game URL without a session id; location.key lets
  // session init re-run and reach 'choosing' even when pathname + search did not change.
  const sessionEndedKey = (location.state as { sessionEnded?: boolean } | null)?.sessionEnded
    ? location.key
    : undefined;
  const { state: campaignState } = useCampaign();

  // BUG FIX: page refresh was creating a new session instead of resuming.
  // `?new=true` is added to the URL by the campaign hub/character-selection
  // flow to force creation of a fresh session on first navigation, but it was
  // never removed afterward - so refreshing the page (URL unchanged) re-ran
  // the forceNew path on mount and silently abandoned the in-progress
  // session for a brand-new one. Once useSessionInitialization confirms the
  // new session was created, strip the param via replace so a refresh takes
  // the normal resume path instead.
  const clearForceNewParam = useCallback(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('new');
        next.delete('continue');
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams]);

  // Initialize game session
  const { sessionData, sessionId, sessionState, startedSessionId, updateGameSessionState } =
    useGameSession(
      campaignIdFromParams,
      characterIdFromParams || undefined,
      forceNew,
      specificSessionId,
      starterCampaignIdFromParams,
      clearForceNewParam,
      continueNew,
      sessionEndedKey,
    );

  useEffect(() => {
    setActiveClientFailureSessionId(sessionId);
    return () => setActiveClientFailureSessionId(undefined);
  }, [sessionId]);
  usePublishShowTargetNumbers(sessionId);

  // Load character and campaign data
  const { isLoading, loadingPhase, error, resolvedCharacterId, missingTarget } = useGameData(
    characterIdFromParams,
    campaignIdFromParams,
    startedSessionId,
  );

  // #2517: gate the game screen on the character's vital state, read in the
  // session load payload. Until it is known, nothing of the game renders.
  const vitalGate = useSessionVitalGate(sessionId);
  const goneSessionId = useGoneSessionId();
  const { campaigns: starterCampaigns, isLoading: starterCampaignsLoading } = useStarterCampaigns();
  const { state: characterState, dispatch: characterDispatch } = useCharacter();

  // #1239 item 1: a fresh continuation session starting below max HP asks
  // "Rest first?" before the game (and its greeting) renders. Dead and
  // completed sessions never reach it — their end states render below.
  const restGate = useSessionRestGate({
    sessionId,
    session: sessionData,
    character: characterState.character,
    dispatch: characterDispatch,
  });

  // A link without ?character: put the hero we found into the URL, then load as usual.
  useEffect(() => {
    if (!resolvedCharacterId) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('character', resolvedCharacterId);
        return next;
      },
      { replace: true },
    );
  }, [resolvedCharacterId, setSearchParams]);

  const isStarterPlaythrough =
    Boolean(starterCampaignIdFromParams) ||
    hasStarterPlaythroughSignal(campaignState.campaign) ||
    hasStarterPlaythroughSignal(sessionData);
  const missingStarterCampaignId = Boolean(
    sessionId && sessionData && !sessionData.starter_campaign_id && isStarterPlaythrough,
  );

  useEffect(() => {
    if (!missingStarterCampaignId || !sessionId) return;

    const message = 'Missing required starter_campaign_id for game session';
    logger.error('[GameContent] Missing required starter_campaign_id', { sessionId });
    userDataApi.reportClientFailure('missing_starter_campaign_id', sessionId, message);
  }, [missingStarterCampaignId, sessionId]);

  const [combatMode, setCombatMode] = useState(false);
  const [showSceneBlurb, setShowSceneBlurb] = useLocalStorage('ui:sceneBlurb', true);

  const handleCombatToggle = useCallback(() => {
    setCombatMode((v) => !v);
  }, []);

  const handleAIResponse = useCallback(async (message: GameAIResponse) => {
    logger.info(
      'AI response received in outer component:',
      message.text?.substring(0, 100) + '...',
    );
  }, []);

  // ⚡ Bolt: Stable callback for scene blurb toggle
  const handleSceneBlurbToggle = useCallback(() => {
    setShowSceneBlurb((v) => !v);
  }, [setShowSceneBlurb]);

  if (missingTarget) {
    return <MissingGameTargetPanel target={missingTarget} campaignId={campaignIdFromParams} />;
  }

  if (goneSessionId !== null && [sessionId, specificSessionId].includes(goneSessionId)) {
    return <MissingGameTargetPanel target="no-session" campaignId={campaignIdFromParams} />;
  }

  // Combine loading states
  const combinedIsLoading = isLoading || sessionState === 'loading';
  const combinedError =
    error ||
    (sessionState === 'error' ? 'We could not load your game session. Please try again.' : null);

  if (combinedIsLoading) {
    return <GameLoadingOverlay loadingPhase={loadingPhase} />;
  }

  if (combinedError) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center p-10 max-w-md">
          <div className="text-destructive mb-4">{combinedError}</div>
          <div className="flex flex-wrap justify-center gap-3">
            <Button onClick={() => window.location.reload()}>Retry</Button>
            <Button asChild variant="outline">
              <Link to="/app">Back to your adventures</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (sessionState === 'legend_required') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <div className="max-w-lg">
          <KeepHeroLegendNotice />
        </div>
      </div>
    );
  }

  if (sessionState === 'hero_fallen') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <div className="max-w-md text-center" role="alert">
          <p className="mb-6 text-lg text-foreground">{HERO_FALLEN.error}</p>
          <div className="flex flex-wrap justify-center gap-3">
            <Button asChild className="min-h-11">
              <Link to={`/app/campaigns/${campaignIdFromParams}?startSession=true`}>
                Choose another hero
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link to="/app">Back to your adventures</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (sessionState === 'choosing') {
    // #1669: the hero has sessions that can be resumed; nothing is created until the player chooses.
    return (
      <EndedSessionChoice
        campaignId={campaignIdFromParams ?? null}
        characterId={characterIdFromParams}
        starterCampaignId={starterCampaignIdFromParams ?? null}
      />
    );
  }

  if (!sessionId || !sessionData) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center p-10 max-w-md">
          <div className="text-muted-foreground mb-4">
            Your story is not open yet. If nothing changes, press Retry.
          </div>
          <Button onClick={() => window.location.reload()}>Retry</Button>
        </div>
      </div>
    );
  }

  if (missingStarterCampaignId) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center p-10 max-w-md">
          <div className="text-destructive mb-4">
            We could not load this adventure. Return to your adventures and open it again.
          </div>
          <Button asChild>
            <Link to="/app">Back to your adventures</Link>
          </Button>
        </div>
      </div>
    );
  }

  const effectiveStarterCampaignId = sessionData.starter_campaign_id || null;

  if (vitalGate.status === 'unknown') {
    // #2517: while the vital state is unknown, a name-only loading state —
    // the composer, sheet and tracker must never render first (run D2's
    // reload showed a live game over a dead character).
    return (
      <div
        role="status"
        className="ir-end-screen flex min-h-screen flex-col items-center justify-center gap-[18px] bg-background"
      >
        <p className="ir-display ir-end-title text-[22px] text-infinite-gold-light">
          {characterState.character?.name ?? ''}
        </p>
        <div
          aria-hidden="true"
          className="ir-end-bar h-1.5 w-[140px] overflow-hidden rounded-sm bg-white/10"
        >
          <i className="ir-end-pulse block h-1.5 w-2/5 rounded-sm bg-infinite-gold" />
        </div>
        <span className="sr-only">Loading your story</span>
      </div>
    );
  }

  if (vitalGate.status === 'error') {
    // The vital read failed: the game does not render until it succeeds, so a dead
    // hero never reaches the live composer. Retry re-runs the read.
    return (
      <div
        role="alert"
        className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-6 text-center"
      >
        {characterState.character?.name && (
          <p className="ir-display text-[22px] text-infinite-gold-light">
            {characterState.character.name}
          </p>
        )}
        <p className="text-muted-foreground">We could not load your story.</p>
        <Button
          type="button"
          onClick={vitalGate.retry}
          className="min-h-11 min-w-11 border border-[color:var(--ir-brass-3)] bg-[linear-gradient(var(--ir-brass-1),var(--ir-brass-2))] text-[color:var(--ir-brass-ink)] hover:opacity-90"
        >
          Try again
        </Button>
      </div>
    );
  }

  if (vitalGate.status === 'ended') {
    // #1669: opened by the link of an ended session. Nothing is created or resumed until the player picks.
    return (
      <GameProviders
        sessionId={sessionId}
        starterCampaignId={effectiveStarterCampaignId}
        characterId={characterIdFromParams}
      >
        <EndedSessionChoice
          campaignId={sessionData.campaign_id ?? null}
          characterId={characterIdFromParams}
          starterCampaignId={effectiveStarterCampaignId}
        />
      </GameProviders>
    );
  }

  if (vitalGate.status === 'dead') {
    const fallen = vitalGate.fallen;
    const starterSlug = fallen.starterCampaignId
      ? (starterCampaigns.find((c) => c.id === fallen.starterCampaignId)?.slug ?? null)
      : null;
    return (
      <GameProviders
        sessionId={sessionId}
        starterCampaignId={effectiveStarterCampaignId}
        characterId={characterIdFromParams}
      >
        <div className="h-[calc(100dvh-var(--notice-height,0px))]">
          <FallenEndState
            characterName={fallen.characterName}
            campaignName={fallen.campaignName}
            portraitUrl={
              characterState.character?.image_url ?? characterState.character?.avatar_url
            }
            identity={[
              characterState.character?.race?.name,
              characterState.character?.class?.name,
              characterState.character?.level ? `Level ${characterState.character.level}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
            chooseHeroHref={buildChooseHeroHref({
              starterSlug,
              campaignId: fallen.campaignId,
            })}
            chooseHeroPending={Boolean(fallen.starterCampaignId) && starterCampaignsLoading}
            storyContent={<FallenStoryLog sessionId={sessionId} />}
            sessionId={sessionId}
            characterId={characterState.character?.id ?? characterIdFromParams}
            premade={false}
            premadeKept={false}
          />
        </div>
      </GameProviders>
    );
  }

  if (vitalGate.status === 'completed') {
    // #1020: the restore half of the completion end state — a one-shot whose
    // session the engine completed shows its ending on load, reload and
    // reconnect, read from the same session load payload as the fallen state
    // above. Session init resumed THIS session to get here (never a
    // continuation — a one-shot has no next session), so the story log behind
    // "Read the story so far" is the finished run's own.
    const completion = vitalGate.completion;
    const starterSlug = completion.starterCampaignId
      ? (starterCampaigns.find((c) => c.id === completion.starterCampaignId)?.slug ?? null)
      : null;
    return (
      <GameProviders
        sessionId={sessionId}
        starterCampaignId={effectiveStarterCampaignId}
        characterId={characterIdFromParams}
      >
        <div className="h-[calc(100dvh-var(--notice-height,0px))]">
          <CampaignCompleteEndState
            sessionId={sessionId}
            characterName={completion.characterName}
            campaignName={completion.campaignName}
            portraitUrl={
              characterState.character?.image_url ?? characterState.character?.avatar_url
            }
            identity={[
              characterState.character?.race?.name,
              characterState.character?.class?.name,
              characterState.character?.level ? `Level ${characterState.character.level}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
            level={characterState.character?.level ?? null}
            experience={characterState.character?.experience ?? null}
            summary={completion.summary}
            chooseHeroHref={buildChooseHeroHref({
              starterSlug,
              campaignId: completion.campaignId,
            })}
            chooseHeroPending={Boolean(completion.starterCampaignId) && starterCampaignsLoading}
            storyContent={<FallenStoryLog />}
            characterId={characterState.character?.id ?? characterIdFromParams}
            premade={false}
            premadeKept={false}
          />
        </div>
      </GameProviders>
    );
  }

  if (restGate.showPrompt) {
    return (
      <SessionRestPrompt
        characterName={characterState.character?.name ?? 'Your hero'}
        currentHp={restGate.currentHp ?? 0}
        maxHp={restGate.maxHp ?? 0}
        resting={restGate.resting}
        restError={restGate.restError}
        onRestFirst={restGate.restFirst}
        onContinue={restGate.continueAsIs}
      />
    );
  }

  return (
    <GameProviders
      sessionId={sessionId}
      starterCampaignId={effectiveStarterCampaignId}
      characterId={characterIdFromParams}
    >
      <GameContentInner
        sessionId={sessionId}
        campaignIdForHandler={campaignIdFromParams ?? null}
        characterIdForHandler={characterIdFromParams ?? null}
        sessionData={sessionData}
        updateGameSessionState={updateGameSessionState}
        combatMode={combatMode}
        setCombatMode={setCombatMode}
        handleCombatToggle={handleCombatToggle}
        handleAIResponse={handleAIResponse}
        showSceneBlurb={showSceneBlurb}
        onSceneBlurbToggle={handleSceneBlurbToggle}
      />
    </GameProviders>
  );
};

// Inner component with access to all context providers
interface GameContentInnerProps {
  sessionId: string;
  campaignIdForHandler: string | null;
  characterIdForHandler: string | null;
  sessionData: ExtendedGameSession;
  updateGameSessionState: (newState: SessionStateUpdater) => Promise<void>;
  combatMode: boolean;
  setCombatMode: (mode: boolean) => void;
  handleCombatToggle: () => void;
  handleAIResponse: (message: GameAIResponse) => Promise<void>;
  showSceneBlurb: boolean;
  onSceneBlurbToggle: () => void;
}

const GameContentInner: React.FC<GameContentInnerProps> = ({
  sessionId,
  campaignIdForHandler,
  characterIdForHandler,
  sessionData,
  updateGameSessionState,
  combatMode,
  showSceneBlurb,
  onSceneBlurbToggle,
  handleAIResponse,
}) => {
  const { isLeftCollapsed, isRightCollapsed, setIsLeftCollapsed, setIsRightCollapsed } =
    useGameRails();
  const [isCombatDetected, setIsCombatDetected] = useState(false);
  const [showTracker, setShowTracker] = useState(false);
  const spellCastHandlerRef = React.useRef<SpellCastHandlerRef['current']>(null);

  // Safety state (placeholder values for future implementation)
  const [lastSafetyCommand] = useState<
    | { type: 'x_card' | 'veil' | 'pause' | 'resume'; timestamp: string; autoTriggered?: boolean }
    | undefined
  >();
  const [contentWarnings] = useState<string[]>([]);
  const [comfortLevel] = useState<'pg' | 'pg13' | 'r' | 'custom'>('pg13');
  const [showSafetyInfo] = useState(false);

  const { messages, sendMessage, isLoading: messagesLoading } = useMessageContext();
  const { createMemory } = useMemoryContext();

  const combatAI = useCombatAIIntegration({
    sessionId,
    characterId: characterIdForHandler || undefined,
    campaignId: campaignIdForHandler || undefined,
  });
  const { state: combatState } = useCombat();

  useStaleClientCheck({ isInCombat: combatState.isInCombat, sessionId });

  const onMemoryCreated = useCallback(
    async (memory: Parameters<typeof createMemory>[0]) => {
      try {
        await createMemory(memory);
      } catch (e) {
        handleAsyncError(e, {
          userMessage: 'Failed to save greeting memory',
          logLevel: 'warn',
          showToast: false,
          context: { location: 'GameContent.onMemoryCreated' },
        });
      }
    },
    [createMemory],
  );
  const { saveOpening, retrySave, isSavingEarlierScene } = useOpeningSave({
    sessionId,
    messages,
    messagesLoading,
    character: useCharacter().state.character,
    campaign: useCampaign().state.campaign as unknown as Parameters<
      typeof useOpeningSave
    >[0]['campaign'],
    sendMessage,
    onMemoryCreated,
  });
  const {
    isGenerating,
    timedOut: greetingTimedOut,
    retry: askForGreeting,
  } = useInitialGreeting({
    sessionId,
    sessionData: sessionData as unknown as Parameters<typeof useInitialGreeting>[0]['sessionData'],
    characterId: characterIdForHandler,
    campaignId: campaignIdForHandler,
    messages,
    messagesLoading: messagesLoading || isSavingEarlierScene,
    onGreetingGenerated: saveOpening,
    onMemoryCreated,
  });
  const isGeneratingGreeting = isGenerating || isSavingEarlierScene;
  const retryGreeting = useCallback(() => {
    if (!retrySave()) askForGreeting();
  }, [retrySave, askForGreeting]);

  React.useEffect(() => {
    setIsCombatDetected(!!combatAI.isInCombat);
  }, [combatAI.isInCombat]);

  const innerHandleAIResponse = React.useCallback(
    async (message: GameAIResponse) => {
      try {
        logger.info(
          'Processing AI response for combat detection:',
          message.text?.substring(0, 100) + '...',
        );

        await handleAIResponse(message);
      } catch (error) {
        handleAsyncError(error, {
          userMessage: 'Failed to process AI response for combat',
          context: { location: 'GameContent.onAIResponseWithCombat' },
        });
      }
    },
    [handleAIResponse],
  );

  const hideCombatTracker = useCallback(() => setShowTracker(false), [setShowTracker]);
  useDeferredCombatSummary({
    isInCombat: combatState.isInCombat,
    activeEncounter: combatState.activeEncounter,
    messages,
    messagesLoading,
    sendMessage,
    onCombatEnded: hideCombatTracker,
  });

  // ⚡ Bolt: Stable callback for scene blurb toggle
  const handleSceneBlurbToggle = useCallback(() => {
    onSceneBlurbToggle();
  }, [onSceneBlurbToggle]);

  return (
    <GameLayout
      sessionId={sessionId}
      campaignIdForHandler={campaignIdForHandler}
      characterIdForHandler={characterIdForHandler}
      sessionData={sessionData}
      updateGameSessionState={updateGameSessionState}
      isLeftCollapsed={isLeftCollapsed}
      isRightCollapsed={isRightCollapsed}
      setIsLeftCollapsed={setIsLeftCollapsed}
      setIsRightCollapsed={setIsRightCollapsed}
      showSceneBlurb={showSceneBlurb}
      onSceneBlurbToggle={handleSceneBlurbToggle}
      combatMode={combatMode}
      showTracker={showTracker}
      setShowTracker={setShowTracker}
      isCombatDetected={isCombatDetected}
      isGeneratingGreeting={isGeneratingGreeting}
      greetingTimedOut={greetingTimedOut}
      onRetryGreeting={retryGreeting}
      innerHandleAIResponse={
        innerHandleAIResponse as unknown as (message: unknown) => Promise<void>
      }
      spellCastHandlerRef={spellCastHandlerRef}
      lastSafetyCommand={lastSafetyCommand}
      contentWarnings={contentWarnings}
      comfortLevel={comfortLevel}
      showSafetyInfo={showSafetyInfo}
    />
  );
};

export default GameContent;

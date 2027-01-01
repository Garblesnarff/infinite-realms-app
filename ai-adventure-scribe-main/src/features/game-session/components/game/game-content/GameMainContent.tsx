import { BookOpen, Brain, Dice6, Home, Sword, X } from 'lucide-react';
import React, { memo } from 'react';
import { createPortal } from 'react-dom';

import { CampaignCompleteEndState } from './CompletionScreen';
import { buildChooseHeroHref, FallenEndState, FallenStoryLog } from './DeathScreen';
import { setFightBoardExpanded } from './fight-board-state';
import { GamePanelControls } from './GamePanelControls';
import { GameSettingsButton } from './GameSettingsButton';
import { currentQueueRoll, queueRollButtonName, queueRollLabel } from './queue-roll-label';
import { RollTraySlotProvider, useStableRollTraySlot } from './roll-tray-slot';
import { TableContextCard } from './TableContextCard';
import { TargetNumbersToggle } from './TargetNumbersToggle';
import { RAILS_SIDE_BY_SIDE } from './use-game-rails';
import { useMapClosesAfterMove } from './use-map-closes-after-move';
import { ChatInput } from '../../chat/ChatInput';
import { ComposerDraftProvider } from '../../chat/composer-draft';
import { MessageList } from '../../chat/MessageList';
import { useFetchDice3DEarly } from '../../dice/dice-3d-code';
import { RegionMapOffer } from '../../story-map/RegionMapOffer';
import {
  closeStoryMap,
  openStoryMap,
  setSessionStoryMapCampaign,
  StoryMapTravelBridge,
  useOpenStoryMapCampaign,
} from '../../story-map/story-map-state';
import { StoryMapPanel } from '../../story-map/StoryMapPanel';
import { refreshStoryMap, useStoryMap } from '../../story-map/useStoryMap';
import { requestMapMoveMode } from '../../tactical/map-move-mode';
import { TacticalMapBoard } from '../../tactical/TacticalMapBoard';
import { useTacticalMapContext } from '../../tactical/TacticalMapProvider';
import { CombatActionBarLive, useCombatChatPlaceholder } from '../CombatActionBar';
import { DyingComposerSlot } from '../dying/DyingComposerSlot';
import { InspirationCoin } from '../InspirationCoin';
import { MessageHandler } from '../message/MessageHandler';
import { refusalUnderLine, storyTurnsLine, useStoryTurnsLeft } from '../message/story-turns-left';
import { resolveCampaignChapterLabel } from '../overhaul/campaign-chapter';
import { CombatTurnBarLive } from '../overhaul/CombatTurnBar';
import { SceneHeader } from '../overhaul/SceneHeader';
import { useOverhaulViewModel } from '../overhaul/useOverhaulViewModel';
import { TimelineRail } from '../TimelineRail';

import type { SpellCastHandlerRef } from '../spell-cast-handler';
import type { CombatTurnPreflightStatus } from '@/hooks/ai/combat-turn-preflight';
import type { ExtendedGameSession, SessionStateUpdater } from '@/hooks/game-session/session-utils';
import type { Character } from '@/types/character';

import { SafetyBanner } from '@/components/safety/SafetyBanner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Z_INDEX } from '@/constants/z-index';
import { useCampaign, useOptionalCampaign } from '@/contexts/CampaignContext';
import { useCharacter, useOptionalCharacter } from '@/contexts/CharacterContext';
import { useGame } from '@/contexts/GameContext';
import { useMessageContext } from '@/contexts/MessageContext';
import { useApplyReduceMotion } from '@/features/settings/useApplyReduceMotion';
import { useOpeningFailure } from '@/hooks/opening-failure';
import { useMediaQuery } from '@/hooks/use-media-query';
import { useStarterCampaigns } from '@/hooks/use-starter-campaigns';
import { stripAssetTags } from '@/lib/utils';
import { useDmWaiting } from '@/services/ai/dm-wait';
import { useSheetCastProgress } from '@/services/combat/sheet-cast-progress';
import { stripEngineGeneratedLines } from '@/utils/engine-lines';

function composerTurnStatus(input: {
  rollPillLabel: string | null;
  isCombatDetected: boolean;
  preflight: CombatTurnPreflightStatus;
  dmWaiting: boolean;
  queueProcessing: boolean;
  onResumeTurn: () => void | Promise<void>;
}): {
  text: string;
  actionLabel?: string;
  actionDisabled?: boolean;
  onAction?: () => void;
} | null {
  if (input.rollPillLabel) return null;
  // #219: recovery copy is a combat-turn concept. Out of combat the composer
  // lock is enough; this line used to read as a story row (#825).
  // #85: while the turn state is loading the TurnBar owns it, so the running
  // strip renders nothing; the failed/unknown states keep their Resume action.
  if (input.preflight === 'running') return null;
  if (input.isCombatDetected && (input.preflight === 'unknown' || input.preflight === 'failed')) {
    const text =
      input.preflight === 'failed'
        ? 'We could not load whose turn it is.'
        : 'We do not know whose turn it is.';
    return {
      text,
      actionLabel: 'Resume turn',
      actionDisabled: false,
      onAction: () => void input.onResumeTurn(),
    };
  }
  // #88: the DM-waiting state moved to the stream's writing row, so the
  // composer line renders nothing for it. dmWaiting/queueProcessing stay on
  // the input so the caller contract is unchanged.
  return null;
}

function TurnStatusLine(props: {
  rollPillLabel: string | null;
  isCombatDetected: boolean;
  preflight: CombatTurnPreflightStatus;
  dmWaiting: boolean;
  queueProcessing: boolean;
  onResumeTurn: () => void | Promise<void>;
}): React.ReactElement | null {
  const turnStatus = composerTurnStatus(props);
  if (!turnStatus) return null;
  return (
    <div
      className="flex items-center justify-between gap-3 px-3 pt-2 text-sm text-muted-foreground"
      role="status"
      aria-live="polite"
      data-testid="composer-status"
    >
      <span>{turnStatus.text}</span>
      {turnStatus.actionLabel && turnStatus.onAction && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label="Resume turn"
          onClick={turnStatus.onAction}
          disabled={turnStatus.actionDisabled}
        >
          {turnStatus.actionLabel}
        </Button>
      )}
    </div>
  );
}

/** The same identity line the restored end screens show (GameContent.tsx). */
const identityLine = (character: Character | null): string =>
  [
    character?.race?.name,
    character?.class?.name,
    character?.level ? `Level ${character.level}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

/**
 * #2517: the fallen end state for the live game screen. Kept as a separate
 * component so GameMainContent itself never calls the character/campaign
 * hooks — the providers are only required on the terminal path, not for
 * every render (some test harnesses render GameMainContent without them).
 * The hero pick routes back into THIS campaign: a starter campaign through
 * its choose-character page, a custom campaign through creation carrying
 * the campaign.
 */
function FallenEndStateWithCharacter({
  finalLines,
  sessionData,
  campaignIdForHandler,
}: {
  finalLines?: string[];
  sessionData: ExtendedGameSession;
  campaignIdForHandler: string | null;
}) {
  const { state: characterState } = useCharacter();
  const { state: campaignState } = useCampaign();
  const { campaigns: starterCampaigns, isLoading: starterCampaignsLoading } = useStarterCampaigns();
  const starterSlug = sessionData.starter_campaign_id
    ? (starterCampaigns.find((c) => c.id === sessionData.starter_campaign_id)?.slug ?? null)
    : null;
  const character = characterState.character;
  return (
    <FallenEndState
      characterName={character?.name ?? null}
      portraitUrl={character?.image_url ?? character?.avatar_url}
      identity={identityLine(character)}
      // A death that happens on the live screen fades in; a reload stays still (GameContent.tsx).
      fadeIn
      finalLines={finalLines}
      campaignName={campaignState.campaign?.name ?? null}
      chooseHeroHref={buildChooseHeroHref({
        starterSlug,
        campaignId: sessionData.campaign_id ?? campaignIdForHandler,
      })}
      chooseHeroPending={Boolean(sessionData.starter_campaign_id) && starterCampaignsLoading}
      storyContent={<FallenStoryLog sessionId={sessionData.id} />}
      sessionId={sessionData.id}
      characterId={characterState.character?.id ?? null}
      // #1239: "chose to keep" means a copy on the roster. This character is
      // that copy, including a starter run, so the offer shows.
      premade={false}
      premadeKept={false}
    />
  );
}

/**
 * #1020: the completion end state for the live game screen, the companion to
 * FallenEndStateWithCharacter above — same providers-on-the-terminal-path
 * pattern, same hero-pick route back into this campaign, same story log.
 */
function CampaignCompleteEndStateWithCharacter({
  summary,
  sessionData,
  campaignIdForHandler,
  sheetIsCurrent,
}: {
  summary: string;
  sessionData: ExtendedGameSession;
  campaignIdForHandler: string | null;
  /** The sheet was read again after the ending turn, so its XP has the ending's award (#1161). */
  sheetIsCurrent: boolean;
}) {
  const { state: characterState } = useCharacter();
  const { state: campaignState } = useCampaign();
  const { campaigns: starterCampaigns, isLoading: starterCampaignsLoading } = useStarterCampaigns();
  const starterSlug = sessionData.starter_campaign_id
    ? (starterCampaigns.find((c) => c.id === sessionData.starter_campaign_id)?.slug ?? null)
    : null;
  return (
    <CampaignCompleteEndState
      sessionId={sessionData.id}
      characterName={characterState.character?.name ?? null}
      portraitUrl={characterState.character?.image_url ?? characterState.character?.avatar_url}
      identity={identityLine(characterState.character)}
      campaignName={campaignState.campaign?.name ?? null}
      summary={summary}
      level={characterState.character?.level ?? null}
      experience={sheetIsCurrent ? (characterState.character?.experience ?? null) : undefined}
      chooseHeroHref={buildChooseHeroHref({
        starterSlug,
        campaignId: sessionData.campaign_id ?? campaignIdForHandler,
      })}
      chooseHeroPending={Boolean(sessionData.starter_campaign_id) && starterCampaignsLoading}
      storyContent={<FallenStoryLog />}
      characterId={characterState.character?.id ?? null}
      // #1239: "chose to keep" means a copy on the roster. This character is
      // that copy, including a starter run, so the offer shows.
      premade={false}
      premadeKept={false}
    />
  );
}

/** #2320: takes the place of the chat box when the story has ended. The last page stays above it. */
function StoryEndBar({ onOpen }: { onOpen: () => void }): React.ReactElement {
  // The button does not take the focus: a space bar pressed to scroll would take the page away.
  return (
    <div
      className="flex flex-col items-center gap-2 px-3 py-4 text-center"
      data-testid="story-end-bar"
    >
      <p role="status" className="ir-narr text-lg text-infinite-gold-light">
        The adventure is complete.
      </p>
      <Button type="button" variant="ir-gold" className="min-h-11 w-full max-w-sm" onClick={onOpen}>
        See how it ended
      </Button>
    </div>
  );
}

/** Pixels from the top of `card` to the top of `dock`, tracked while `active`. */
function useHeightAboveDock(
  active: boolean,
  cardRef: React.RefObject<HTMLElement>,
  dockRef: React.RefObject<HTMLElement>,
): number | null {
  const [height, setHeight] = React.useState<number | null>(null);
  React.useLayoutEffect(() => {
    const card = cardRef.current;
    const dock = dockRef.current;
    if (!active || !card || !dock) return;
    const measure = (): void =>
      setHeight(Math.max(0, dock.getBoundingClientRect().top - card.getBoundingClientRect().top));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [active, cardRef, dockRef]);
  return height;
}

/**
 * GameMainContent Component
 *
 * Contains the primary game interface including chat, stats, combat status, and scene info.
 * Handles message flow, typing indicators, and pending roll notifications.
 */

interface GameMainContentProps {
  sessionId: string;
  tableHeaderSlot?: HTMLElement | null;
  /** The End-session row: the panel buttons and the gear menu sit here, before End session. */
  tableControlsSlot?: HTMLElement | null;
  tableRollSlot?: HTMLElement | null;
  onOpenTablePanel?: (tab: 'character' | 'memory' | 'journal') => void;
  campaignIdForHandler: string | null;
  characterIdForHandler: string | null;
  sessionData: ExtendedGameSession;
  updateGameSessionState: (newState: SessionStateUpdater) => Promise<void> | void;
  showSceneBlurb: boolean;
  onSceneBlurbToggle: () => void;
  isLeftCollapsed: boolean;
  isRightCollapsed: boolean;
  /** The left rail is showing the tactical map, so the center column offers no Map button. */
  mapInRail?: boolean;
  onLeftToggle: () => void;
  onRightToggle: () => void;
  /**
   * Receives the story box, the area between the header and the dock. On a narrow screen the
   * layout portals the open rail and the floating buttons into it, so they stop above the
   * roll tray and the chat box instead of covering them (#2281).
   */
  storyBoxRef?: (el: HTMLDivElement | null) => void;
  /** #2402: the fight map lies over the story, and the function that closes it; null when not. */
  onMapSheetChange?: (close: (() => void) | null) => void;
  showTracker: boolean;
  setShowTracker: (v: boolean) => void;
  isCombatDetected: boolean;
  isGeneratingGreeting: boolean;
  /** #865: the greeting generation passed its stall deadline; the overlay offers a retry. */
  greetingTimedOut?: boolean;
  /** #865: re-request the opening scene from the stalled overlay. */
  onRetryGreeting?: () => void;
  innerHandleAIResponse: (message: unknown) => Promise<void>;
  spellCastHandlerRef: SpellCastHandlerRef;
  lastSafetyCommand?: {
    type: 'x_card' | 'veil' | 'pause' | 'resume';
    timestamp: string;
    autoTriggered?: boolean;
  };
  contentWarnings: string[];
  comfortLevel: 'pg' | 'pg13' | 'r' | 'custom';
  showSafetyInfo: boolean;
  /**
   * #2517: tells the layout the fallen end state has replaced this column,
   * so the panels, tracker and floating controls leave the page too — the
   * end state is a page state, not an overlay over a live game.
   */
  onFallenChange?: (fallen: boolean) => void;
  /** #2383: the ending of a one-shot is on the screen, so this story does not go on. */
  onStoryEndedChange?: (ended: boolean) => void;
}

/**
 * ⚡ Bolt: Wrapped in React.memo to prevent redundant re-renders of the main game area.
 * Since this component sits between the three primary layout panels, memoization
 * is critical for maintaining UI responsiveness during side panel toggles or
 * atmospheric background transitions.
 */
export const GameMainContent: React.FC<GameMainContentProps> = memo(
  ({
    sessionId,
    tableHeaderSlot,
    tableControlsSlot,
    tableRollSlot,
    onOpenTablePanel,
    campaignIdForHandler,
    characterIdForHandler,
    sessionData,
    updateGameSessionState,
    showSceneBlurb,
    onSceneBlurbToggle,
    isLeftCollapsed,
    isRightCollapsed,
    mapInRail = false,
    onLeftToggle,
    onRightToggle,
    storyBoxRef,
    onMapSheetChange,
    showTracker,
    setShowTracker,
    isCombatDetected,
    isGeneratingGreeting,
    greetingTimedOut = false,
    onRetryGreeting,
    innerHandleAIResponse,
    spellCastHandlerRef,
    lastSafetyCommand,
    contentWarnings,
    comfortLevel,
    showSafetyInfo,
    onFallenChange,
    onStoryEndedChange,
  }) => {
    useApplyReduceMotion();
    const chatScrollRef = React.useRef<HTMLDivElement>(null);
    const rollTraySlot = useStableRollTraySlot(tableRollSlot ?? null);
    const [tableTurnSlot, setTableTurnSlot] = React.useState<HTMLDivElement | null>(null);
    // The tactical map never sits in this column. When the rail is not showing it, a Map
    // button opens it in a sheet over the stream only, so it can't cover the tray or input.
    const tactical = useTacticalMapContext();
    const hasTacticalMap = Boolean(tactical?.map);
    const [mapSheetOpen, setMapSheetOpen] = React.useState(false);
    const closeMapSheet = React.useCallback(() => setMapSheetOpen(false), []);
    useMapClosesAfterMove(tactical, closeMapSheet);
    const showMapButton = hasTacticalMap && !mapInRail;
    const showMapSheet = showMapButton && mapSheetOpen;
    React.useEffect(() => {
      onMapSheetChange?.(showMapSheet ? closeMapSheet : null);
    }, [showMapSheet, closeMapSheet, onMapSheetChange]);
    // #1754: the region map opens where the fight board does: the rail when it shows the
    // board, else a sheet in this column with the same bounds.
    const storyMapCampaignId = useOpenStoryMapCampaign();
    const showStoryMapSheet = storyMapCampaignId !== null && !mapInRail;
    React.useEffect(() => () => closeStoryMap(), [sessionId]);
    // The sheet covers the card from its top down to the dock (tray + chat box), never lower.
    const cardRef = React.useRef<HTMLDivElement>(null);
    const dockRef = React.useRef<HTMLDivElement>(null);
    const mapSheetHeight = useHeightAboveDock(showMapSheet || showStoryMapSheet, cardRef, dockRef);
    const { queueStatus, sendMessage, messages } = useMessageContext();
    // The plaque's scene location: the newest message that carries one (CombatTurnBar does the same).
    const sceneLocation = React.useMemo(
      () =>
        [...messages].reverse().find((message) => message.context?.location)?.context?.location ??
        undefined,
      [messages],
    );
    // #1523: the Chronicle dialog's empty state offers the same End session control.
    const starterCampaignId = sessionData.starter_campaign_id ?? null;
    const chronicleEndSession = React.useMemo(
      () => ({
        campaignId: campaignIdForHandler,
        characterId: characterIdForHandler ?? sessionData.character_id ?? null,
        starterCampaignId,
      }),
      [campaignIdForHandler, characterIdForHandler, sessionData.character_id, starterCampaignId],
    );
    // #90: in combat the chat box says what to do, or whose turn it is.
    const combatChatPlaceholder = useCombatChatPlaceholder();
    // #90: the ActionBar's Move opens the map in move mode — the rail on desktop, the sheet on
    // a phone (#2252).
    const openMapInMoveMode = React.useCallback(() => {
      requestMapMoveMode();
      if (mapInRail) {
        if (isLeftCollapsed) onLeftToggle();
      } else {
        setMapSheetOpen(true);
      }
    }, [mapInRail, isLeftCollapsed, onLeftToggle]);
    // #1754: no map button unless the server returns a map for this campaign. Player-made
    // campaigns, other users' campaigns and any failed load all leave the plaque plain.
    const mapCampaignId = sessionData.starter_campaign_id ? campaignIdForHandler : null;
    // #1906: map progress is kept per campaign and hero; ask for this session's hero.
    const mapCharacterId = characterIdForHandler ?? sessionData.character_id ?? null;
    const storyMap = useStoryMap(mapCampaignId ?? null, mapCharacterId);
    const storyMapAvailable = storyMap.status === 'ready';
    // #1878: with a story map, the plaque names the map's current place; chat messages often
    // carry no location. Without one it keeps the newest message's location.
    const plaqueLocation = storyMap.view?.current?.name ?? sceneLocation;
    // #1884: the left rail offers the region map too; it is a separate tree (GameLayout).
    React.useEffect(() => {
      setSessionStoryMapCampaign(mapCampaignId ?? null, mapCharacterId);
      return () => setSessionStoryMapCampaign(null);
    }, [mapCampaignId, mapCharacterId]);
    const openRegionMap = React.useMemo(
      () =>
        mapCampaignId && storyMapAvailable
          ? (plaque: HTMLElement) => {
              setMapSheetOpen(false);
              openStoryMap(mapCampaignId, plaque, mapCharacterId);
            }
          : undefined,
      [mapCampaignId, mapCharacterId, storyMapAvailable],
    );
    const openFightBoard = React.useMemo(
      () =>
        sessionData.starter_campaign_id && hasTacticalMap
          ? () => {
              closeStoryMap();
              if (mapInRail) {
                // #1883: with the rail already open the board is in view but small; open it at
                // full size, as the rail's "Open full map" does.
                if (isLeftCollapsed) onLeftToggle();
                else setFightBoardExpanded(true);
              } else {
                setMapSheetOpen(true);
              }
            }
          : undefined,
      [sessionData.starter_campaign_id, hasTacticalMap, mapInRail, isLeftCollapsed, onLeftToggle],
    );
    // #1877: the server writes the DM's map place before it answers, so a new DM reply may have
    // moved the player. Load the map again; the plaque and the open map both follow.
    const lastDmReplyId = React.useMemo(
      () => [...messages].reverse().find((message) => message.sender === 'dm')?.id,
      [messages],
    );
    useFetchDice3DEarly(lastDmReplyId !== undefined);
    const seenDmReplyId = React.useRef(lastDmReplyId);
    React.useEffect(() => {
      if (seenDmReplyId.current === lastDmReplyId) return;
      seenDmReplyId.current = lastDmReplyId;
      if (mapCampaignId) refreshStoryMap(mapCampaignId);
    }, [mapCampaignId, lastDmReplyId]);
    // The pill covers the whole wait for the DM, not only the database write the queue reports
    // (#2418). A cast's result is shown by scrolling the feed to its newest card.
    const dmWaiting = useDmWaiting();
    // #88: names for the opening-scene body, read optionally so this column
    // still renders without the character/campaign providers (#2517).
    const optionalCharacter = useOptionalCharacter();
    const greetingCharacterName = optionalCharacter?.state?.character?.name ?? null;
    const dyingCharacterStats = Array.isArray(optionalCharacter?.state?.character?.character_stats)
      ? optionalCharacter?.state?.character?.character_stats?.[0]
      : optionalCharacter?.state?.character?.character_stats;
    const isDyingOutsideFight =
      !isCombatDetected &&
      dyingCharacterStats?.vital_state === 'dying' &&
      (dyingCharacterStats?.current_hit_points ?? 0) === 0;
    // #1811: a dying hero's message is one death save. That send does not go through the queue,
    // which drops a second press of Send (#2305), so a second press would roll a second save.
    const deathSaveRunningRef = React.useRef(false);
    const oneDeathSave =
      (send: (text: string) => Promise<void>) =>
      async (text: string): Promise<void> => {
        if (deathSaveRunningRef.current) return;
        deathSaveRunningRef.current = true;
        try {
          await send(text);
        } finally {
          deathSaveRunningRef.current = false;
        }
      };
    const greetingCampaignName = useOptionalCampaign()?.state?.campaign?.name ?? null;
    // Presses on the action bar. The story follows each one as it does a sent line (#2132).
    const [barActions, setBarActions] = React.useState(0);
    // #2320: why the opening scene did not come; the start screen shows it with "Try again".
    const openingFailure = useOpeningFailure();
    const castPhase = useSheetCastProgress().cast?.phase;
    React.useEffect(() => {
      const feed = chatScrollRef.current;
      if (castPhase === 'done' && feed) feed.scrollTop = feed.scrollHeight;
    }, [castPhase]);
    const { state: gameState } = useGame();
    // #2517: when the terminal state arrives (death event, 409 restore,
    // reconnect re-check), this column is replaced by the fallen end state
    // and the layout is told so the rest of the game UI leaves the page.
    const [terminalUiState, setTerminalUiState] = React.useState<{ finalLines?: string[] } | null>(
      null,
    );
    const handleTerminalDeathStateChange = React.useCallback(
      (state: { finalLines?: string[] } | null) => {
        setTerminalUiState(state ? { finalLines: state.finalLines } : null);
      },
      [],
    );
    // #1020: the campaign's ending landed — the completion state arrives from
    // the message handler once the ending turn has settled — and, when the player
    // asks for it (#2320), this column is replaced by the completion end state. The
    // layout is told through the same onFallenChange signal: it only needs
    // "an end state replaced this column", so the panels and controls leave
    // the page for a completion exactly as they do for a fall.
    const [completionUiState, setCompletionUiState] = React.useState<{
      summary: string;
      sessionId: string;
    } | null>(null);
    const handleCampaignCompletedStateChange = React.useCallback(
      (state: { summary: string; sessionId: string } | null) => {
        setCompletionUiState(state ? { summary: state.summary, sessionId: state.sessionId } : null);
      },
      [],
    );
    // #2320: the last page stays until the player asks for the end screen. A reload shows that
    // screen at once (GameContent).
    const storyEnded = completionUiState !== null && completionUiState.sessionId === sessionId;
    const [endScreenOpen, setEndScreenOpen] = React.useState(false);
    React.useEffect(() => setEndScreenOpen(false), [sessionId]);
    // The sheet as it was when the story ended: its refresh after the ending turn makes a new one.
    const heroAtEnding = React.useRef<unknown>(undefined);
    if (!storyEnded) heroAtEnding.current = optionalCharacter?.state?.character;
    const isFallenState = terminalUiState !== null || (storyEnded && endScreenOpen);
    React.useEffect(() => {
      onFallenChange?.(isFallenState);
    }, [onFallenChange, isFallenState]);
    React.useEffect(() => {
      onStoryEndedChange?.(storyEnded);
    }, [onStoryEndedChange, storyEnded]);
    // Queue state, not getCurrentDiceRoll(): that getter reads a ref and lags one render.
    // The queue's current roll is the only request with a visible control (the dice popup in
    // MessageListContainer), so it alone may raise the pill, the banner, and the input lock.
    // Rolls parsed from chat text have no popup; letting them lock the composer left a
    // "Roll required" banner with nothing to click (#2234).
    const queuedRoll = currentQueueRoll(gameState.diceRollQueue);
    const rollButtonName = queueRollButtonName(queuedRoll);
    const rollPillLabel = queuedRoll ? queueRollLabel(queuedRoll) : null;
    const rollBlocksInput = Boolean(rollPillLabel);
    // #2134: on a wide Table screen the roll tray is the right column, not above the chat box.
    const wideTable = useMediaQuery(RAILS_SIDE_BY_SIDE);
    const rollWhere = tableRollSlot && wideTable ? 'on the right' : 'above';
    // "Your roll: <what for>" stands in front of it, so it does not say that again (#2107).
    const completionBanner = rollPillLabel ? `Tap the ${rollButtonName} ${rollWhere}` : null;
    // Saved descriptions from before #2256 may still hold "⚙️ Engine:" lines.
    const sceneBlurb = stripEngineGeneratedLines(
      stripAssetTags(sessionData.current_scene_description || ''),
    );
    const mapUnavailableTile = (
      <span className="flex min-h-11 shrink-0 items-center rounded border border-[#a9823f] bg-[#0c1322] px-3 text-[#f6e3b8]">
        Map unavailable
      </span>
    );
    const overhaul = useOverhaulViewModel({
      chapterLabel: resolveCampaignChapterLabel(sessionData.turn_count),
      sceneBlurb,
    });
    // #2321: the player learns in time that his story turns for today run out.
    const storyTurnsLeft = useStoryTurnsLeft(isGeneratingGreeting);
    const turnsLeftLine = storyTurnsLine(storyTurnsLeft, {
      inFight: Boolean(overhaul.combat?.active),
      rollWaiting: rollBlocksInput,
    });

    if (terminalUiState) {
      return (
        <div className="flex-1 min-w-0 min-h-0 order-2 layout-main flex flex-col h-full">
          <FallenEndStateWithCharacter
            finalLines={terminalUiState.finalLines}
            sessionData={sessionData}
            campaignIdForHandler={campaignIdForHandler}
          />
        </div>
      );
    }

    if (completionUiState && storyEnded && endScreenOpen) {
      return (
        <div className="flex-1 min-w-0 min-h-0 order-2 layout-main flex flex-col h-full">
          <CampaignCompleteEndStateWithCharacter
            summary={completionUiState.summary}
            sessionData={sessionData}
            campaignIdForHandler={campaignIdForHandler}
            sheetIsCurrent={optionalCharacter?.state?.character !== heroAtEnding.current}
          />
        </div>
      );
    }

    return (
      <div className="flex-1 min-w-0 min-h-0 order-2 layout-main flex flex-col h-full">
        {tableHeaderSlot &&
          createPortal(
            <div className="relative" data-testid="table-screen-header">
              <SceneHeader
                title={overhaul.scene.title}
                tableExtra={<InspirationCoin />}
                location={plaqueLocation}
                party={overhaul.party}
                combat={overhaul.combat}
                blurb={showSceneBlurb ? overhaul.scene.blurb : undefined}
                onSceneInfo={onSceneBlurbToggle}
                onOpenMap={openRegionMap}
                onOpenFightBoard={openFightBoard}
              />
              <div ref={setTableTurnSlot} data-testid="table-turn-slot" />
              <SafetyBanner
                isPaused={(sessionData as unknown as { is_paused?: boolean })?.is_paused || false}
                lastSafetyCommand={lastSafetyCommand}
                contentWarnings={contentWarnings}
                comfortLevel={comfortLevel}
                showSafetyInfo={showSafetyInfo}
              />
            </div>,
            tableHeaderSlot,
          )}
        {tableControlsSlot &&
          createPortal(
            <>
              <Button asChild variant="outline" className="h-11 w-11 min-h-11 min-w-11 p-0">
                <a href="/app" aria-label="Back to your adventures" title="Back to your adventures">
                  <Home aria-hidden="true" />
                </a>
              </Button>
              <nav aria-label="Table panels" className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 w-11 min-h-11 min-w-11 p-0"
                  aria-label="Open tracker"
                  title="Tracker"
                  onClick={() => setShowTracker(true)}
                >
                  <Sword aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 w-11 min-h-11 min-w-11 p-0"
                  aria-label="Memory"
                  title="Memory"
                  onClick={() => onOpenTablePanel?.('memory')}
                >
                  <Brain aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 w-11 min-h-11 min-w-11 p-0"
                  aria-label="Journal"
                  title="Journal"
                  onClick={() => onOpenTablePanel?.('journal')}
                >
                  <BookOpen aria-hidden="true" />
                </Button>
              </nav>
              {/* #1973: the gear is not at the right edge on a phone, so a panel hung from it ran past
                  the left edge. Under 700 px the panel hangs from the whole controls row instead. */}
              <details className="relative z-50 max-[699px]:static" title="Table controls">
                <summary
                  aria-label="Table controls"
                  className="ir-brass-btn flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded"
                >
                  ⚙
                </summary>
                <div className="absolute right-0 z-50 max-[699px]:right-2 flex w-72 max-w-[90vw] flex-col gap-2 rounded border border-[#a9823f] bg-[#0c1322] p-3 shadow-xl">
                  <GamePanelControls
                    sessionId={sessionId}
                    isLeftCollapsed={isLeftCollapsed}
                    isRightCollapsed={isRightCollapsed}
                    showSceneBlurb={showSceneBlurb}
                    onLeftToggle={onLeftToggle}
                    onRightToggle={onRightToggle}
                    onSceneBlurbToggle={onSceneBlurbToggle}
                    endSession={chronicleEndSession}
                    isFallen={isFallenState}
                  />
                  <TargetNumbersToggle />
                  <GameSettingsButton />
                  {showMapButton && (
                    <Button
                      type="button"
                      onClick={() => setMapSheetOpen((open) => !open)}
                      className="min-h-11"
                    >
                      {showMapSheet ? 'Hide map' : 'Open map'}
                    </Button>
                  )}
                  <Button
                    type="button"
                    onClick={() => setShowTracker(!showTracker)}
                    className="min-h-11"
                  >
                    {showTracker ? 'Close Tracker' : 'Open Tracker'}
                  </Button>
                </div>
              </details>
            </>,
            tableControlsSlot,
          )}
        <Card
          ref={cardRef}
          className="ir-panel mobile-chat relative flex h-full flex-col overflow-hidden border border-white/10 bg-[linear-gradient(180deg,#0c1322,#0a0f1c)] shadow-2xl transition-all duration-300"
        >
          {/* Enhanced Content Area - Chat is always visible; tracker lives in a sheet */}
          {/* No min-h-0 here: this column's minimum is the stream's floor plus the tray plus the
              chat box, and the header above shrinks instead. */}
          <div className="flex-1 flex flex-col relative bg-gradient-to-b from-card/60 via-card/40 to-card/60 transition-all duration-300">
            <MessageHandler
              sessionId={sessionId}
              campaignId={campaignIdForHandler || null}
              characterId={characterIdForHandler}
              turnCount={sessionData.turn_count ?? 0}
              updateGameSessionState={
                updateGameSessionState as unknown as (
                  // eslint-disable-next-line @typescript-eslint/no-explicit-any
                  newState: Partial<any>,
                ) => Promise<void>
              }
              onAIResponse={innerHandleAIResponse}
              spellCastHandlerRef={spellCastHandlerRef}
              onTerminalDeathStateChange={handleTerminalDeathStateChange}
              onCampaignCompletedStateChange={handleCampaignCompletedStateChange}
            >
              {({
                handleSendMessage,
                isProcessing,
                isReconnecting,
                isStillThinking,
                attackWaitLabel,
                sendError,
                timedOutWithPendingEntry,
                onRetry,
                retryInFlight,
                savedReplyReading,
                combatTurnUiState,
                onResumeTurn,
              }) => (
                <RollTraySlotProvider value={rollTraySlot}>
                  <ComposerDraftProvider>
                    <StoryMapTravelBridge closeMap={showStoryMapSheet} />
                    {/* min-h-24: the newest story line keeps a place above the tray. contain:size keeps the
                      story's length out of this column's minimum height. */}
                    <div
                      ref={storyBoxRef}
                      data-testid="story-box"
                      className="relative flex min-h-24 flex-1 flex-col overflow-hidden [contain:size]"
                    >
                      {isCombatDetected &&
                        tableTurnSlot &&
                        createPortal(
                          <CombatTurnBarLive
                            turnInFlight={isProcessing}
                            onOpenMap={showMapButton ? () => setMapSheetOpen(true) : undefined}
                          />,
                          tableTurnSlot,
                        )}
                      <MessageList
                        onSendFullMessage={handleSendMessage}
                        onRetryTurn={onRetry}
                        // A waiting roll owns the wait (the tray shows it), so the
                        // writing row stays away exactly like the old composer
                        // line did when rollPillLabel was set.
                        isDmWriting={(dmWaiting || queueStatus === 'processing') && !rollPillLabel}
                        retryInFlight={retryInFlight}
                        timedOutWithPendingEntry={timedOutWithPendingEntry}
                        sessionId={sessionId}
                        containerRef={chatScrollRef}
                        barActions={barActions}
                        suppressEmptyState={isGeneratingGreeting}
                        storyEnded={storyEnded}
                      />
                      <TimelineRail rootRef={chatScrollRef} />
                    </div>

                    {/* Enhanced loading indicator for initial greeting */}
                    {isGeneratingGreeting && (
                      <div
                        className="absolute inset-0 bg-background/80 backdrop-blur-md flex items-center justify-center animate-in fade-in duration-300"
                        style={{ zIndex: Z_INDEX.CARD_HOVER }}
                      >
                        <div className="bg-card border border-border/60 rounded-xl p-8 shadow-2xl max-w-md mx-4 transform animate-in slide-in-from-bottom-4 duration-500">
                          <div className="flex flex-col items-center text-center space-y-6">
                            {/* #88: one opening state — title, body, dots. The second
                              spinner is gone; the stalled branch below stays (#865). */}
                            <div className="space-y-3">
                              <h3 className="font-heading text-xl text-infinite-gold">
                                {openingFailure
                                  ? 'Your story has not started yet'
                                  : 'Your story is starting'}
                              </h3>
                              {openingFailure ? (
                                <p
                                  role="alert"
                                  className="text-sm text-muted-foreground leading-relaxed"
                                >
                                  {openingFailure}
                                </p>
                              ) : (
                                <p className="text-sm text-muted-foreground leading-relaxed">
                                  The Dungeon Master is writing the opening scene for{' '}
                                  {greetingCharacterName ?? 'your character'} in{' '}
                                  {greetingCampaignName ?? 'this campaign'}. This takes about ten
                                  seconds.
                                </p>
                              )}
                            </div>
                            {openingFailure ? (
                              onRetryGreeting && (
                                <Button onClick={onRetryGreeting}>Try again</Button>
                              )
                            ) : greetingTimedOut ? (
                              <div className="space-y-3" role="status">
                                <p className="text-sm text-muted-foreground leading-relaxed">
                                  This is taking longer than usual — the opening scene may have
                                  stalled.
                                </p>
                                {onRetryGreeting && (
                                  <Button onClick={onRetryGreeting}>Try again</Button>
                                )}
                              </div>
                            ) : (
                              <div className="flex items-center justify-center gap-1">
                                <div className="w-2 h-2 bg-infinite-gold rounded-full animate-bounce [animation-delay:-0.3s]"></div>
                                <div className="w-2 h-2 bg-infinite-teal rounded-full animate-bounce [animation-delay:-0.15s]"></div>
                                <div className="w-2 h-2 bg-infinite-gold rounded-full animate-bounce"></div>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )}

                    <div
                      className="flex shrink-0 gap-2 overflow-x-auto p-1 lg:hidden"
                      data-testid="table-phone-tiles"
                    >
                      {showMapButton && (
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11 shrink-0"
                          onClick={() => setMapSheetOpen(true)}
                        >
                          Open full map
                        </Button>
                      )}
                      {/* #1884: out of a fight, a campaign with a story map offers it here. */}
                      {overhaul.combat?.active ? (
                        !showMapButton && mapUnavailableTile
                      ) : (
                        <RegionMapOffer
                          oneLine
                          campaignId={mapCampaignId ?? null}
                          characterId={mapCharacterId}
                          fallback={showMapButton ? null : mapUnavailableTile}
                        />
                      )}
                      {/* Out of a fight it only said the adventure's name, which the header has (#2402). */}
                      {overhaul.combat?.active && (
                        <TableContextCard sessionId={sessionId} compact />
                      )}
                    </div>
                    {/* The dock: roll status and chat box. The roll itself is portaled into the table column. */}
                    <div ref={dockRef} className="shrink-0">
                      {/* One line, in flow, from the same queue roll that fills the tray, so it
                      exists only while the tray does (#2234). */}
                      {rollPillLabel && (
                        <div
                          className="hidden border-t border-infinite-gold/20 bg-infinite-dark/60 px-3 py-1.5 sm:block"
                          role="status"
                          aria-live="polite"
                        >
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-infinite-gold">
                            <Dice6 className="h-4 w-4 shrink-0" aria-hidden="true" />
                            <span className="font-semibold">Your roll: {rollPillLabel}</span>
                            <span className="text-muted-foreground">{completionBanner}</span>
                          </div>
                        </div>
                      )}

                      {/* Input Area at bottom. In flow, not sticky: a sticky chat box sat on top of the
                      tray's buttons whenever the column ran out of room. #2517: when the character
                      has fallen this whole column is replaced by the end state above, so the
                      composer is never left live under a death screen. */}
                      <div
                        className="relative border-0 bg-transparent backdrop-blur-sm pb-4 md:pb-[env(safe-area-inset-bottom)]"
                        style={{ zIndex: Z_INDEX.STICKY }}
                      >
                        {storyEnded ? (
                          <StoryEndBar onOpen={() => setEndScreenOpen(true)} />
                        ) : (
                          <DyingComposerSlot
                            onSendMessage={handleSendMessage}
                            isProcessing={isProcessing}
                            promptOpen={rollBlocksInput}
                          >
                            {/* #90: the one place to act in combat. A pending roll owns the turn
                            (the tray shows it), so the bar waits for it. */}
                            {!rollBlocksInput && (
                              <CombatActionBarLive
                                turnInFlight={isProcessing}
                                onSendMessage={sendMessage}
                                onSendText={(text) => handleSendMessage(text)}
                                onFightEnded={(endLine) =>
                                  void handleSendMessage(endLine, { intent: 'combat_end_turn' })
                                }
                                onAct={() => setBarActions((count) => count + 1)}
                                onMove={openMapInMoveMode}
                              />
                            )}
                            <TurnStatusLine
                              rollPillLabel={rollPillLabel}
                              isCombatDetected={isCombatDetected}
                              preflight={combatTurnUiState.preflight}
                              dmWaiting={dmWaiting}
                              queueProcessing={queueStatus === 'processing'}
                              onResumeTurn={onResumeTurn}
                            />
                            {isDyingOutsideFight && (
                              <div
                                data-testid="dying-status"
                                className="px-3 py-1 text-sm font-semibold text-red-400"
                              >
                                You are dying. Send any message to roll a death save. 10 or more is
                                a success. Three successes save you, three failures kill you.
                              </div>
                            )}
                            {savedReplyReading && (
                              <div role="status" className="px-3 py-1 text-sm">
                                Checking if the reply was saved…
                              </div>
                            )}
                            {turnsLeftLine && (
                              <p
                                role="status"
                                data-testid="story-turns-left"
                                className="px-5 pb-0.5 pt-1 text-xs leading-tight text-muted-foreground"
                              >
                                {turnsLeftLine}
                              </p>
                            )}
                            <ChatInput
                              // Text that is typed in one game does not go to the next one (#2313).
                              key={sessionId}
                              sessionId={sessionId}
                              onSendMessage={
                                isDyingOutsideFight
                                  ? oneDeathSave(handleSendMessage)
                                  : handleSendMessage
                              }
                              isReconnecting={isReconnecting}
                              isStillThinking={isStillThinking}
                              attackWaitLabel={rollBlocksInput ? null : attackWaitLabel}
                              sendError={refusalUnderLine(sendError, storyTurnsLeft) ?? undefined}
                              // #2048: no Retry while the saved-reply reads run; the server may have
                              // applied the turn, and a second send would write a second DM reply.
                              onRetry={savedReplyReading ? undefined : onRetry}
                              retryInFlight={retryInFlight}
                              placeholder={
                                isDyingOutsideFight
                                  ? 'Send any message to roll a death save'
                                  : !isCombatDetected
                                    ? 'Speak to the table… “I feint high and cut at its legs”'
                                    : combatChatPlaceholder
                              }
                              disabledReason={
                                isGeneratingGreeting
                                  ? 'You can type once the scene appears'
                                  : rollBlocksInput && !isProcessing
                                    ? `Tap the ${rollButtonName} ${rollWhere} to continue`
                                    : undefined
                              }
                              isDisabled={
                                isGeneratingGreeting ||
                                isProcessing ||
                                rollBlocksInput ||
                                // 'running' is the turn lock, in and out of combat. 'unknown'/'failed'
                                // are combat-turn recovery states: out of combat they must not wedge
                                // the composer with no banner and no Resume button (#219).
                                combatTurnUiState.preflight === 'running' ||
                                (isCombatDetected &&
                                  (combatTurnUiState.preflight === 'unknown' ||
                                    combatTurnUiState.preflight === 'failed'))
                              }
                            />
                          </DyingComposerSlot>
                        )}
                      </div>
                    </div>
                  </ComposerDraftProvider>
                </RollTraySlotProvider>
              )}
            </MessageHandler>
          </div>

          {showStoryMapSheet && storyMapCampaignId && (
            <div
              id="story-map-sheet"
              className="absolute inset-x-0 top-0 overflow-y-auto border-b border-infinite-gold/25 bg-infinite-dark/95 p-2 backdrop-blur-sm"
              style={{ zIndex: Z_INDEX.CARD_HOVER, height: mapSheetHeight ?? undefined }}
            >
              <StoryMapPanel campaignId={storyMapCampaignId} layout="sheet" />
            </div>
          )}
          {showMapSheet && (
            <div
              id="tactical-map-sheet"
              role="dialog"
              aria-modal="false"
              aria-label="Tactical map"
              className="absolute inset-x-0 top-0 flex flex-col overflow-y-auto border-b border-infinite-gold/25 bg-infinite-dark/95 backdrop-blur-sm"
              style={
                {
                  zIndex: Z_INDEX.CARD_HOVER,
                  height: mapSheetHeight ?? undefined,
                  // The canvas sizes itself to fit the sheet (see canvasClassName below).
                  '--map-sheet-h': mapSheetHeight == null ? undefined : `${mapSheetHeight}px`,
                } as React.CSSProperties
              }
              onKeyDown={(event) => {
                if (event.key === 'Escape') setMapSheetOpen(false);
              }}
            >
              <div className="flex justify-end px-3 pt-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setMapSheetOpen(false)}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                  Close map
                </Button>
              </div>
              <TacticalMapBoard
                sessionId={sessionId}
                className="mx-3 mb-3"
                canvasClassName="h-[max(8rem,min(52vh,520px,calc(var(--map-sheet-h,100vh)_-_6rem)))]"
              />
            </div>
          )}
        </Card>
      </div>
    );
  },
);

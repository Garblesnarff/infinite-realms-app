import React, { useLayoutEffect, useState, useCallback, memo } from 'react';
import { createPortal } from 'react-dom';

import { BuildSessionStatus } from './BuildSessionStatus';
import { EndSessionButton } from './EndSessionButton';
import { GameCombatSheet } from './GameCombatSheet';
import { GameLeftPanel } from './GameLeftPanel';
import { GameMainContent } from './GameMainContent';
import { GameRightPanel } from './GameRightPanel';
import { RailOverStoryLayer } from './RailOverStoryLayer';
import { StoryEndedContext } from './story-ended-context';
import { TableContextCard } from './TableContextCard';
import { useBackClosesPanel } from './use-back-closes-panel';
import { RAILS_SIDE_BY_SIDE, RAIL_OVER_STORY } from './use-game-rails';
import { closeStoryMap, useOpenStoryMapCampaign } from '../../story-map/story-map-state';
import { TacticalMapProvider } from '../../tactical/TacticalMapProvider';
import { resolveCampaignChapterLabel } from '../overhaul/campaign-chapter';
import { TableBackdrop, TableDefs, TableFelt } from '../table/TableMaterials';

import type { SpellCastHandlerRef } from '../spell-cast-handler';
import type { ExtendedGameSession, SessionStateUpdater } from '@/hooks/game-session/session-utils';

import { Z_INDEX } from '@/constants/z-index';
import { useSceneBackground } from '@/contexts/SceneBackgroundContext';
import { useSmallBackground } from '@/features/campaigns/table/SmallPicture';
import { useMediaQuery } from '@/hooks/use-media-query';

/**
 * GameLayout Component
 *
 * Main layout orchestrator for the game interface.
 * Manages the three-column grid layout with responsive collapsing panels.
 * Handles top offset calculation for sticky navigation.
 */

interface GameLayoutProps {
  sessionId: string;
  campaignIdForHandler: string | null;
  characterIdForHandler: string | null;
  sessionData: ExtendedGameSession;
  updateGameSessionState: (newState: SessionStateUpdater) => Promise<void>;
  isLeftCollapsed: boolean;
  isRightCollapsed: boolean;
  setIsLeftCollapsed: (v: boolean | ((prev: boolean) => boolean)) => void;
  setIsRightCollapsed: (v: boolean | ((prev: boolean) => boolean)) => void;
  showSceneBlurb: boolean;
  onSceneBlurbToggle: () => void;
  combatMode: boolean;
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
}

/**
 * ⚡ Bolt: Wrapped in React.memo to prevent redundant re-renders of the entire layout.
 * Optimized with useCallback for stable handlers to ensure memoized children
 * (LeftPanel, RightPanel, etc.) don't re-render unless their specific props change.
 */
export const GameLayout: React.FC<GameLayoutProps> = memo(
  ({
    sessionId,
    campaignIdForHandler,
    characterIdForHandler,
    sessionData,
    updateGameSessionState,
    showSceneBlurb,
    onSceneBlurbToggle,
    combatMode,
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
  }) => {
    const [tableHeaderSlot, setTableHeaderSlot] = useState<HTMLDivElement | null>(null);
    const [tableControlsSlot, setTableControlsSlot] = useState<HTMLDivElement | null>(null);
    const [tableRollSlot, setTableRollSlot] = useState<HTMLDivElement | null>(null);
    const [tableDrawerOpen, setTableDrawerOpen] = useState(false);
    const [tableDrawerRequest, setTableDrawerRequest] = useState(0);
    const [tableLeftHidden, setTableLeftHidden] = useState(false);
    const [tableDrawerTab, setTableDrawerTab] = useState<'character' | 'memory' | 'journal'>(
      'character',
    );
    const openTablePanel = useCallback((tab: 'character' | 'memory' | 'journal'): void => {
      setTableDrawerTab(tab);
      setTableDrawerRequest((request) => request + 1);
      setTableDrawerOpen(true);
    }, []);
    // "Show the roll" closes the drawer under the player's focus, which would drop focus to the
    // page. Hand it to the roll card so a keyboard or screen-reader player lands on the roll (#1974).
    const showTheRoll = useCallback((): void => {
      setTableDrawerOpen(false);
      const request = tableRollSlot?.querySelector<HTMLElement>(
        "[data-testid='dice-roll-request']",
      );
      if (!request) return;
      const control = request.querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])',
      );
      if (control) {
        control.focus();
        return;
      }
      request.tabIndex = -1;
      request.focus();
    }, [tableRollSlot]);
    const [topOffset, setTopOffset] = useState(0);
    const { currentBackgroundUrl, isTransitioning } = useSceneBackground();
    // The same size as SceneImageBand asks for, so the picture above the story costs no second one.
    const sceneBackground = useSmallBackground(currentBackgroundUrl, [1200, 1200], 'contain');

    const handleRailOverStoryClose = useCallback((): void => {
      setTableDrawerOpen(false);
    }, []);
    const showTableTexture = useMediaQuery('(min-width: 1280px)');
    const tableDesktop = useMediaQuery(RAILS_SIDE_BY_SIDE);
    const mapInRail = !tableLeftHidden && tableDesktop;
    // #2517: when the character falls, the end state is the whole page — the
    // panels, tracker and floating controls are not rendered at all.
    const [isFallen, setIsFallen] = useState(false);
    const [storyEnded, setStoryEnded] = useState(false);
    // Below md an open rail has no column. It opens over the story box instead, which ends
    // where the dock (roll tray + chat box) begins, so no panel can cover the composer (#2281).
    // The floating buttons move into the story box too, off the chat box.
    const overStory = useMediaQuery(RAIL_OVER_STORY);
    const [storyBox, setStoryBox] = useState<HTMLDivElement | null>(null);
    const portalToStory = overStory ? storyBox : null;

    // Below lg every panel lies over the story, so the phone's Back closes it first (#2402).
    const storyMapOpen = useOpenStoryMapCampaign() !== null;
    const [closeFightMap, setCloseFightMap] = useState<(() => void) | null>(null);
    const onMapSheetChange = useCallback((close: (() => void) | null): void => {
      setCloseFightMap(() => close);
    }, []);
    const closePanels = useCallback((): void => {
      setTableDrawerOpen(false);
      setShowTracker(false);
      closeStoryMap();
      closeFightMap?.();
    }, [setShowTracker, closeFightMap]);
    useBackClosesPanel(
      !tableDesktop &&
        !isFallen &&
        (tableDrawerOpen || showTracker || storyMapOpen || closeFightMap !== null),
      closePanels,
    );

    // Measure sticky nav + breadcrumbs height to constrain viewport
    useLayoutEffect(() => {
      const calc = (): void => {
        const nav = document.getElementById('app-nav')?.offsetHeight || 0;
        const crumbs = document.getElementById('app-breadcrumbs')?.offsetHeight || 0;
        setTopOffset(nav + crumbs);
      };
      calc();
      window.addEventListener('resize', calc);
      return () => window.removeEventListener('resize', calc);
    }, []);

    const leftPanel = (
      <GameLeftPanel
        sessionId={sessionId}
        isCollapsed={tableLeftHidden}
        onToggle={() => setTableLeftHidden(true)}
        onOpenSheet={() => openTablePanel('character')}
        chapterLabel={resolveCampaignChapterLabel(sessionData?.turn_count)}
      />
    );
    const rightPanel = (
      <GameRightPanel
        sessionId={sessionId}
        isFallen={isFallen}
        isCollapsed={!tableDrawerOpen}
        initialTab={tableDrawerTab}
        initialTabRequest={tableDrawerRequest}
        sessionData={sessionData}
        updateGameSessionState={updateGameSessionState}
        combatMode={combatMode}
        spellCastHandlerRef={spellCastHandlerRef}
        onToggle={() => setTableDrawerOpen((open) => !open)}
      />
    );

    const page = (
      <div
        className="ir-table-walnut relative max-w-full overflow-x-hidden bg-background"
        style={{ ['--top-offset' as string]: `${topOffset}px` }}
      >
        {/* Explore board: walnut table, candle and the SVG filters every parchment sheet uses. */}
        <TableDefs />
        <TableBackdrop textured={showTableTexture} />
        {/* Scene background layer */}
        {sceneBackground && (
          <div
            className="fixed inset-0 pointer-events-none transition-opacity duration-1000"
            style={{
              backgroundImage: `url(${sceneBackground})`,
              backgroundSize: 'cover',
              backgroundPosition: 'center',
              opacity: isTransitioning ? 0 : 0.15,
              zIndex: Z_INDEX.BASE,
            }}
          >
            {/* Dark overlay for better readability */}
            <div className="absolute inset-0 bg-gradient-to-t from-background via-background/80 to-background/60" />
          </div>
        )}

        <div
          className="w-full h-[calc(100dvh-var(--top-offset,0px)-var(--notice-height,0px))] mobile-bottom-safe overflow-hidden relative flex flex-col"
          style={{ zIndex: Z_INDEX.DROPDOWN }}
        >
          {!isFallen && (
            <div className="relative z-20 flex items-center justify-end gap-1 px-2 py-0 xl:absolute xl:right-6 xl:top-2">
              <div
                ref={setTableControlsSlot}
                data-testid="table-controls-slot"
                className="flex items-center gap-1"
              />
              <EndSessionButton
                sessionId={sessionId}
                campaignId={campaignIdForHandler}
                characterId={characterIdForHandler ?? sessionData.character_id ?? null}
                starterCampaignId={sessionData.starter_campaign_id ?? null}
              />
            </div>
          )}
          {!isFallen && (
            <div
              ref={setTableHeaderSlot}
              data-testid="table-header-slot"
              className="relative z-10 shrink-0 xl:pt-3"
            />
          )}
          <TacticalMapProvider
            key={sessionId}
            sessionId={sessionId}
            setLeftCollapsed={setTableLeftHidden}
          >
            <div
              key={sessionId}
              className={`ir-ts-game-grid grid relative transition-all duration-300 ease-in-out flex-1 min-h-0 gap-2 md:gap-3 items-stretch ${
                isFallen
                  ? 'grid-cols-1 w-full'
                  : tableLeftHidden
                    ? 'grid-cols-1 grid-rows-[minmax(0,1fr)] lg:grid-rows-1 lg:grid-cols-[minmax(0,1fr)_280px] xl:grid-cols-[minmax(0,1fr)_326px] lg:mx-3 lg:mb-3 lg:gap-4 lg:px-4 lg:pb-4 lg:pt-6 xl:mx-6 xl:mb-4 xl:gap-8 xl:px-8 xl:pb-5 xl:pt-8'
                    : 'grid-cols-1 grid-rows-[auto_minmax(0,1fr)] lg:grid-rows-1 lg:grid-cols-[240px_minmax(0,1fr)_280px] xl:grid-cols-[264px_minmax(0,1fr)_326px] lg:mx-3 lg:mb-3 lg:gap-4 lg:px-4 lg:pb-4 lg:pt-6 xl:mx-6 xl:mb-4 xl:gap-8 xl:px-8 xl:pb-5 xl:pt-8'
              }`}
            >
              {/* The felt starts under the DM screen, so the panels overlap its top edge. */}
              {!isFallen && (
                <TableFelt
                  textured={showTableTexture}
                  className="-z-10 inset-0 hidden lg:block lg:-top-10"
                />
              )}
              {/* Left Campaign Panel */}
              {!isFallen && leftPanel}

              {/* Main Content Area */}
              <GameMainContent
                sessionId={sessionId}
                tableHeaderSlot={tableHeaderSlot}
                tableControlsSlot={tableControlsSlot}
                tableRollSlot={tableRollSlot}
                onOpenTablePanel={openTablePanel}
                campaignIdForHandler={campaignIdForHandler}
                characterIdForHandler={characterIdForHandler}
                sessionData={sessionData}
                updateGameSessionState={updateGameSessionState}
                showSceneBlurb={showSceneBlurb}
                onSceneBlurbToggle={onSceneBlurbToggle}
                isLeftCollapsed={tableLeftHidden}
                isRightCollapsed={!tableDrawerOpen}
                mapInRail={mapInRail}
                onLeftToggle={() => setTableLeftHidden((hidden) => !hidden)}
                onRightToggle={() => setTableDrawerOpen((open) => !open)}
                storyBoxRef={setStoryBox}
                onMapSheetChange={onMapSheetChange}
                showTracker={showTracker}
                setShowTracker={setShowTracker}
                isCombatDetected={isCombatDetected}
                isGeneratingGreeting={isGeneratingGreeting}
                greetingTimedOut={greetingTimedOut}
                onRetryGreeting={onRetryGreeting}
                innerHandleAIResponse={innerHandleAIResponse}
                spellCastHandlerRef={spellCastHandlerRef}
                lastSafetyCommand={lastSafetyCommand}
                contentWarnings={contentWarnings}
                comfortLevel={comfortLevel}
                showSafetyInfo={showSafetyInfo}
                onFallenChange={setIsFallen}
                onStoryEndedChange={setStoryEnded}
              />

              {!isFallen && (
                <aside
                  data-testid="table-roll-column"
                  className="contents lg:order-3 lg:flex lg:min-h-0 lg:flex-col lg:gap-3 lg:overflow-y-auto"
                >
                  <div className="ir-ts-tray-head hidden rounded-xl border-2 border-[#a9823f] bg-[#4b1116] p-3 text-[#f6e3b8] lg:block">
                    <h2 className="font-heading text-lg font-bold">Roll at the table</h2>
                    <p className="ir-table-roll-wait text-sm">
                      The rules engine waits for your roll.
                    </p>
                  </div>
                  <div
                    ref={setTableRollSlot}
                    data-testid="table-roll-slot"
                    className="ir-table-roll-host fixed inset-x-0 bottom-0 z-50 max-h-[70dvh] overflow-y-auto empty:hidden lg:static lg:max-h-none lg:overflow-visible"
                  />
                  <div className="ir-ts-scene-wrap hidden lg:block">
                    <TableContextCard sessionId={sessionId} />
                  </div>
                </aside>
              )}
              {/* A drawer opened on a narrow screen: over the story, above the dock. */}
              {!isFallen &&
                portalToStory &&
                overStory &&
                tableDrawerOpen &&
                createPortal(
                  <RailOverStoryLayer key="right" onClose={handleRailOverStoryClose} sizeByCast>
                    {rightPanel}
                  </RailOverStoryLayer>,
                  portalToStory,
                )}

              {!overStory && tableDrawerOpen && !isFallen && (
                <div className="absolute inset-y-0 right-0 z-[51] flex w-[min(90vw,380px)] flex-col overflow-hidden bg-[#0b1120] shadow-2xl">
                  {/* The drawer sits over the roll column. While a roll waits there, this note
                      says so and gives the roll back (#1974); ir-table.css shows it only then. */}
                  <div className="ir-drawer-roll-note hidden shrink-0 items-center justify-between gap-3 border-b-2 border-[#a9823f] bg-[#4b1116] px-3 py-2 text-[#f6e3b8]">
                    <p role="status" className="font-semibold">
                      A roll is waiting.
                    </p>
                    <button
                      type="button"
                      className="ir-brass-btn min-h-11 shrink-0 rounded px-3 font-semibold"
                      onClick={showTheRoll}
                    >
                      Show the roll
                    </button>
                  </div>
                  <div className="min-h-0 flex-1 [&>*]:h-full">{rightPanel}</div>
                </div>
              )}
              {/* Combat Tracker Sheet */}
              {!isFallen && (
                <GameCombatSheet
                  showTracker={showTracker}
                  setShowTracker={setShowTracker}
                  sessionId={sessionId}
                />
              )}
            </div>
          </TacticalMapProvider>
          {!isFallen && (
            // Out of flow: the build line takes no height and keeps the 12 px text floor. The copy button
            // gets a 44x44 hit box on every pointer (#1421 target rule): a transparent ::before
            // anchored to its bottom-right corner, so the box stays inside the table.
            <div
              data-testid="table-build-line"
              className="pointer-events-none absolute bottom-0 right-1 z-10 ir-text-min leading-none [&>button]:pointer-events-auto [&>button]:relative [&>button]:!min-h-0 [&>button]:!min-w-0 [&>button]:before:absolute [&>button]:before:bottom-0 [&>button]:before:right-0 [&>button]:before:h-11 [&>button]:before:w-11 [&>button]:before:content-['']"
            >
              <BuildSessionStatus sessionId={sessionId} />
            </div>
          )}
        </div>
      </div>
    );
    return <StoryEndedContext.Provider value={storyEnded}>{page}</StoryEndedContext.Provider>;
  },
);

GameLayout.displayName = 'GameLayout';

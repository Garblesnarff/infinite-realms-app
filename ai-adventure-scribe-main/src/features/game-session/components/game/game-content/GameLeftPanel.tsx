import React, { memo, useEffect, useRef, useState } from 'react';

import { setFightBoardExpanded, useFightBoardExpanded } from './fight-board-state';
import { RegionMapOffer } from '../../story-map/RegionMapOffer';
import { useSessionStoryMapCampaign } from '../../story-map/story-map-state';
import { useMapMoveModeRequested } from '../../tactical/map-move-mode';
import { TacticalMapBoard } from '../../tactical/TacticalMapBoard';
import { useTacticalMapContext } from '../../tactical/TacticalMapProvider';
import { LeftRailLive } from '../overhaul/LeftRailLive';

import type { TacticalMap } from '../../tactical/tactical-map-state';

import { useOptionalCombat } from '@/contexts/CombatContext';
import '@/styles/ir-table-parts.css';

/** Ink for each terrain in the chat-mode sketch. Walls read as solid ink, water as a wash. */
const TERRAIN_INK: Record<string, string> = {
  wall: '#2a1a0c',
  door_closed: '#7a4e1c',
  door_open: '#b8864a',
  difficult: '#8a6a3c',
  water: '#7d97a6',
  pit: '#1d1409',
  obscured: '#9a8a6a',
};

/**
 * Smallest square, in CSS px, at which the rail board is readable: below it the token letters
 * (drawn at max(10px, 55% of a square)) no longer fit inside a token (#1973 item 4c).
 */
const RAIL_BOARD_MIN_SQUARE_PX = 18;

/**
 * Whether the closed rail tile has room for a readable board. It decides only while the board is
 * drawn, from the canvas's own box: the rail's height follows its content, so the button cannot
 * tell how much room a board would get. It watches the board's wrapper, so a canvas that mounts
 * again (after the board's own Collapse and Expand) or grows or shrinks is measured again. After
 * the window resizes, the board is tried again. While the button shows, the same wrapper is
 * watched: if it grows past the size it settled at, for any reason (a card above it folds, a
 * panel opens or closes), the board is tried again and the canvas measure decides once more.
 */
function useRailBoardReadable(
  map: { width: number; height: number } | null | undefined,
): [React.RefCallback<HTMLDivElement>, boolean] {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [readable, setReadable] = useState(true);
  const mapWidth = map?.width ?? 0;
  const mapHeight = map?.height ?? 0;
  useEffect(() => {
    if (readable) return;
    const retry = (): void => setReadable(true);
    window.addEventListener('resize', retry);
    return () => window.removeEventListener('resize', retry);
  }, [readable]);
  useEffect(() => {
    setReadable(true);
  }, [mapWidth, mapHeight]);
  // The button's wrapper is as large as the board's wrapper would be (both fill the tile), so it
  // tells when the tile has grown for a reason other than a window resize (#2060 review).
  useEffect(() => {
    if (readable || !box || typeof ResizeObserver === 'undefined') return;
    let settled: { width: number; height: number } | null = null;
    const observer = new ResizeObserver(() => {
      const { width, height } = box.getBoundingClientRect();
      if (width === 0 || height === 0) return;
      // The first reading is the size the button settled at; only growth after it retries.
      if (!settled) {
        settled = { width, height };
        return;
      }
      if (width > settled.width + 1 || height > settled.height + 1) setReadable(true);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [box, readable]);
  useEffect(() => {
    if (!box || !readable || mapWidth === 0 || mapHeight === 0) return;
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const canvas = box.querySelector('canvas');
      if (!canvas) return;
      const r = canvas.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      if (Math.min(r.width / mapWidth, r.height / mapHeight) < RAIL_BOARD_MIN_SQUARE_PX)
        setReadable(false);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [box, readable, mapWidth, mapHeight]);
  return [setBox, readable];
}

/**
 * The chat-mode map: the same tactical map data as the battle grid, drawn as a parchment
 * sketch with ink lines. It reads the map that already exists; nothing is invented.
 */
const MapSketch: React.FC<{ map: TacticalMap }> = ({ map }) => {
  const cells = Array.isArray(map.cells) ? map.cells : [];
  const rows = cells.length;
  const cols = rows > 0 && Array.isArray(cells[0]) ? cells[0].length : 0;
  return (
    <div className="ir-map-sketch">
      <p className="ir-map-sketch-label">MAP SKETCH</p>
      {rows > 0 && cols > 0 ? (
        <svg
          viewBox={`0 0 ${cols} ${rows}`}
          className="block h-auto w-full"
          role="img"
          aria-label="Map sketch"
          shapeRendering="crispEdges"
        >
          {cells.flatMap((row, y) =>
            (Array.isArray(row) ? row : []).map((cell, x) => {
              const ink = TERRAIN_INK[cell?.terrain ?? 'floor'];
              return (
                <g key={`${x}-${y}`}>
                  <rect
                    x={x}
                    y={y}
                    width={1}
                    height={1}
                    fill="none"
                    stroke="#5a4226"
                    strokeOpacity={0.25}
                    strokeWidth={0.04}
                  />
                  {ink ? (
                    <rect
                      x={x + 0.08}
                      y={y + 0.08}
                      width={0.84}
                      height={0.84}
                      fill={ink}
                      fillOpacity={cell?.terrain === 'wall' ? 0.9 : 0.35}
                    />
                  ) : null}
                </g>
              );
            }),
          )}
          {(map.entities ?? []).map((entity) => (
            <circle
              key={entity.id}
              cx={entity.x + 0.5}
              cy={entity.y + 0.5}
              r={0.3}
              fill={entity.type === 'pc' ? '#1f3f7a' : '#7a1016'}
              stroke="#2a1a0c"
              strokeWidth={0.06}
            />
          ))}
        </svg>
      ) : (
        <p className="text-sm">No map drawn yet.</p>
      )}
      {map.sceneDescription ? (
        <p className="ir-map-sketch-caption">{map.sceneDescription}</p>
      ) : null}
    </div>
  );
};

/**
 * GameLeftPanel Component
 *
 * Wrapper for the left sidebar. Renders the navy+gold overhaul left rail
 * (Current Campaign / Objective / Region Map / Party / Encounter Tracker).
 * In a fight the tactical map sits on top of the rail, out of the center column, so it can
 * never cover the roll tray or the chat box (#2252).
 */

interface GameLeftPanelProps {
  sessionId: string;
  isCollapsed: boolean;
  onToggle: () => void;
  onOpenSheet: () => void;
  chapterLabel?: string;
}

export const GameLeftPanel: React.FC<GameLeftPanelProps> = memo(
  ({ sessionId, isCollapsed, chapterLabel, onOpenSheet }) => {
    // #1883: the plaque's "Open fight board" expands the board too, so the flag is shared.
    const mapExpanded = useFightBoardExpanded();
    useEffect(() => () => setFightBoardExpanded(false), [sessionId]);
    // #1953 item 2: the plaque opens the board while focus stays on the plaque, outside this
    // section, so a key handler on the section never heard Escape. While the board is open at
    // full size, Escape anywhere closes it, and focus moves into the board on open.
    const boardRef = useRef<HTMLElement>(null);
    // On close, focus goes back to the control that opened the board. The rail's own open button
    // unmounts while the board is open (focus is then on the body), so its replacement takes focus.
    const wasOpenRef = useRef(false);
    const openerRef = useRef<HTMLElement | null>(null);
    useEffect(() => {
      if (mapExpanded || !wasOpenRef.current) return;
      wasOpenRef.current = false;
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener?.isConnected) opener.focus();
      else boardRef.current?.querySelector<HTMLElement>('[data-board-opener]')?.focus();
    }, [mapExpanded]);
    useEffect(() => {
      if (!mapExpanded) return;
      wasOpenRef.current = true;
      openerRef.current =
        document.activeElement instanceof HTMLElement && document.activeElement !== document.body
          ? document.activeElement
          : null;
      boardRef.current?.focus();
      const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') setFightBoardExpanded(false);
      };
      document.addEventListener('keydown', onKeyDown);
      return () => document.removeEventListener('keydown', onKeyDown);
    }, [mapExpanded]);
    const tactical = useTacticalMapContext();
    const inCombat = useOptionalCombat()?.state.isInCombat ?? false;
    const [railBoardBox, railBoardReadable] = useRailBoardReadable(tactical?.map);
    // #2133: the action bar's Move needs a board to choose a square on. Where the rail is too
    // short to draw one, no board is mounted to take the request, so open it at full size.
    const moveRequested = useMapMoveModeRequested();
    const hasMap = Boolean(tactical?.map);
    useEffect(() => {
      if (moveRequested && inCombat && hasMap && !isCollapsed && !railBoardReadable)
        setFightBoardExpanded(true);
    }, [moveRequested, inCombat, hasMap, isCollapsed, railBoardReadable]);
    // #1884: out of a fight, a campaign with a story map offers it here.
    const storyMapCampaignId = useSessionStoryMapCampaign();
    if (isCollapsed) return null;

    // Combat keeps the battle grid. Outside combat the same map data shows as a sketch.
    // The grid is gated on combat alone (#1487).
    const showBattleGrid = inCombat;
    const map = (
      <section
        key="map"
        ref={boardRef}
        tabIndex={mapExpanded ? -1 : undefined}
        data-testid="table-map-tile"
        role={mapExpanded ? 'dialog' : undefined}
        aria-label={mapExpanded ? 'Tactical map' : undefined}
        aria-modal={mapExpanded ? false : undefined}
        // Open, the map sits above the roll column's z-50 tray (#1974 item 3). Closed in a fight,
        // the board takes the height the character card leaves and no more (#1973).
        className={
          mapExpanded
            ? 'fixed inset-4 z-[60] flex flex-col overflow-hidden rounded-xl border-2 border-[#a9823f] bg-[#0c1322] p-3 text-[#f6e3b8]'
            : `hidden rounded-xl border border-[#a9823f] bg-[#0c1322] p-3 text-[#f6e3b8] ${showBattleGrid ? 'lg:flex lg:flex-1 lg:flex-col' : 'lg:block'}`
        }
      >
        {!showBattleGrid && tactical?.map ? (
          <>
            <MapSketch map={tactical.map} />
            <RegionMapOffer campaignId={storyMapCampaignId} />
          </>
        ) : (
          <>
            {/* Open, the title and Close sit in the board's own toolbar row, so the board takes
                the rest of the dialog's height (#1974). */}
            {!(mapExpanded && showBattleGrid && tactical?.map) && (
              <h2 className="font-heading font-bold">Map</h2>
            )}
            {showBattleGrid && tactical?.map && !mapExpanded && !railBoardReadable ? (
              // Too little room in the rail for readable squares: a clear way to the full board
              // instead of a tiny map (#1973 item 4c).
              <div ref={railBoardBox} className="flex min-h-0 flex-1 flex-col justify-center">
                <button
                  type="button"
                  data-board-opener
                  className="ir-brass-btn min-h-11 rounded px-4 font-semibold"
                  onClick={() => setFightBoardExpanded(true)}
                >
                  Open the board
                </button>
              </div>
            ) : showBattleGrid && tactical?.map ? (
              <div
                ref={mapExpanded ? undefined : railBoardBox}
                className="flex min-h-0 flex-1 flex-col"
              >
                <TacticalMapBoard
                  sessionId={sessionId}
                  toolbarLead={
                    mapExpanded ? (
                      <div className="flex min-w-0 flex-1 items-center justify-between gap-3 text-[#f6e3b8]">
                        <h2 className="font-heading text-base font-bold">Map</h2>
                        <button
                          type="button"
                          className="min-h-11 underline"
                          onClick={() => setFightBoardExpanded(false)}
                        >
                          Close full map
                        </button>
                      </div>
                    ) : undefined
                  }
                  className="flex min-h-0 flex-1 flex-col"
                  canvasClassName={
                    mapExpanded ? 'h-full min-h-0 flex-1' : 'h-0 min-h-16 flex-1 basis-0'
                  }
                />
                {!mapExpanded && (
                  <button
                    type="button"
                    data-board-opener
                    className="min-h-11 underline"
                    onClick={() => setFightBoardExpanded(true)}
                  >
                    Open full map →
                  </button>
                )}
              </div>
            ) : showBattleGrid ? (
              <p>Map unavailable</p>
            ) : (
              <RegionMapOffer campaignId={storyMapCampaignId} fallback={<p>Map unavailable</p>} />
            )}
          </>
        )}
      </section>
    );
    const rail = (
      // The card keeps its full height: the map shrinks, then the column scrolls (#1973).
      <div key="rail" className="shrink-0">
        <LeftRailLive sessionId={sessionId} chapterLabel={chapterLabel} onOpenSheet={onOpenSheet} />
      </div>
    );
    return (
      <div className="order-1 md:order-1 w-full md:w-auto min-h-0 h-full flex flex-col gap-3 overflow-y-auto">
        {[rail, map]}
      </div>
    );
  },
);

GameLeftPanel.displayName = 'GameLeftPanel';

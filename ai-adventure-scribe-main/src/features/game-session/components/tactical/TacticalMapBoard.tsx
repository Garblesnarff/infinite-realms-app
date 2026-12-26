import { Maximize2, Minimize2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { consumeMapMoveMode, setMoveModeArmed, useMapMoveModeRequested } from './map-move-mode';
import {
  entityFootprint,
  livingFirst,
  type Point,
  type TacticalEntity,
  type TacticalMap,
} from './tactical-map-state';
import { TacticalMapCanvas } from './TacticalMapCanvas';
import { useTacticalMapContext, type TacticalMapState } from './TacticalMapProvider';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useCombat } from '@/contexts/CombatContext';
import { cn } from '@/lib/utils';
import {
  CombatIntentRefusedError,
  executeAuthoritativeCombatIntent,
} from '@/services/combat/combat-action-executor';
import { participantMarks } from '@/services/combat/participant-marks';
import { confirmPendingSpellArea } from '@/services/combat/spell-target-save-bridge';

type Props = {
  sessionId: string;
  /** Canvas height classes; the rail is narrower than the sheet. */
  canvasClassName?: string;
  className?: string;
  /** Shown at the start of the toolbar row (the full-size board's title and Close, #1974). */
  toolbarLead?: ReactNode;
};

/** What the marks on the canvas mean (#2133). Only the kinds that are on this board are listed. */
function BoardLegend({ map }: { map: TacticalMap }): JSX.Element {
  const has = (type: TacticalEntity['type']): boolean =>
    map.entities.some((entity) => entity.type === type);
  const mark = 'inline-block h-2.5 w-2.5 border';
  const items = [
    has('pc') && ['Your side', `${mark} rotate-45 border-infinite-gold bg-infinite-teal`],
    has('monster') && ['Foe', `${mark} rounded-full border-[rgb(245,148,120)] bg-[rgb(190,72,72)]`],
    (has('npc') || has('object')) && [
      'Other',
      `${mark} rounded-full border-white/55 bg-infinite-purple`,
    ],
  ].filter((item): item is [string, string] => Boolean(item));
  return (
    <ul
      aria-label="Board legend"
      className="flex w-fit flex-wrap items-center gap-x-3 rounded bg-infinite-dark/95 px-2 py-1 text-xs text-white"
    >
      {items.map(([label, swatch]) => (
        <li key={label} className="flex items-center gap-1.5">
          <span aria-hidden="true" className={swatch} />
          {label}
        </li>
      ))}
      {[...new Set((map.spellGround ?? []).map(({ name }) => name))].map((name) => (
        <li key={name} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block h-2.5 w-2.5 bg-[rgb(86,150,84)]" />
          {name}: slow ground
        </li>
      ))}
      {map.cells.some((row) => row.some((cell) => cell.decoration)) && (
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="text-infinite-gold">
            ◆
          </span>
          Scenery (gold symbols)
        </li>
      )}
    </ul>
  );
}

export function TacticalMapBoard(props: Props): JSX.Element {
  const shared = useTacticalMapContext();
  if (!shared) throw new Error('TacticalMapBoard requires TacticalMapProvider');
  return <TacticalMapBoardView {...props} tactical={shared} />;
}

function TacticalMapBoardView({
  tactical,
  canvasClassName,
  className,
  toolbarLead,
}: Props & { tactical: TacticalMapState }): JSX.Element | null {
  const { map, animation, request, degradeLine, aoeTemplate, setAoeTemplate } = tactical;
  const { state: combatState } = useCombat();
  const currentTurnId = combatState.activeEncounter?.currentTurnParticipantId;
  const participants = combatState.activeEncounter?.participants;
  const marks = useMemo(
    () =>
      new Map(
        (participants ?? []).flatMap((participant) => {
          const labels = participantMarks(participant).map(({ label }) => label);
          return labels.length ? [[participant.id, labels.join(', ')] as const] : [];
        }),
      ),
    [participants],
  );
  const [collapsed, setCollapsed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [moves, setMoves] = useState<Point[]>([]);
  const [hovered, setHovered] = useState<Point | null>(null);
  // Says why a click did nothing, so a map that ignores a click does not look broken (#1797).
  const [hint, setHint] = useState<string | null>(null);
  const turnRef = useRef(currentTurnId);
  const [lineOfSight, setLineOfSight] = useState<{
    from: TacticalEntity;
    to: TacticalEntity;
    distanceFeet: number;
    cover: number;
    hasLineOfSight: boolean;
  } | null>(null);
  const activePlayer = useMemo(
    () =>
      map?.entities.find((entity) => entity.id === currentTurnId && entity.type === 'pc') ?? null,
    [map, currentTurnId],
  );
  const selected = map?.entities.find((entity) => entity.id === selectedId) ?? null;
  // #90: the ActionBar's Move opens the map with the player's token already selected and its
  // reachable squares showing, the same state a click on the token gives.
  const moveModeRequested = useMapMoveModeRequested();
  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );
  // #1797: Move mode ends when the turn ends. A new turn starts with no selection and no
  // reachable squares, so a list from an earlier turn cannot move the hero or light up squares.
  useEffect(() => {
    if (turnRef.current === currentTurnId) return;
    turnRef.current = currentTurnId;
    setSelectedId(null);
    setMoves([]);
    setLineOfSight(null);
    setHint(null);
  }, [currentTurnId]);
  useEffect(() => {
    setMoveModeArmed(selectedId !== null);
  }, [selectedId]);
  useEffect(() => () => setMoveModeArmed(false), []);
  /** Selects the hero, lights the squares in reach, and says what to do next (#2133). */
  const armMove = useCallback(
    async (hero: TacticalEntity): Promise<void> => {
      const turnAtRequest = turnRef.current;
      const response = await request<{ moves: Point[] }>(
        `/valid-moves/${encodeURIComponent(hero.id)}`,
      ).catch(() => null);
      // A reply that lands after the turn changed is for the old turn: drop it.
      if (!mountedRef.current || turnRef.current !== turnAtRequest) return;
      if (!response?.ok) {
        setHint('The squares in reach did not load. Press Move again.');
        return;
      }
      setSelectedId(hero.id);
      setMoves(response.data.moves);
      setLineOfSight(null);
      // The server's list always holds the square the hero stands on.
      setHint(
        response.data.moves.some((move) => move.x !== hero.x || move.y !== hero.y)
          ? 'Choose a lit square on the board to move there.'
          : 'No square is in reach.',
      );
    },
    [request],
  );
  useEffect(() => {
    if (!moveModeRequested) return;
    // Taking the request re-renders with it cleared, so the reply is kept unless the board left.
    consumeMapMoveMode();
    setCollapsed(false);
    if (!activePlayer) {
      setHint('Move is for your turn.');
      return;
    }
    void armMove(activePlayer);
  }, [moveModeRequested, activePlayer, armMove]);
  const previewPath =
    activePlayer && hovered && moves.some((move) => move.x === hovered.x && move.y === hovered.y)
      ? [{ x: activePlayer.x, y: activePlayer.y }, hovered]
      : [];

  if (!map) return null;
  const cell = hovered ? map.cells[hovered.y]?.[hovered.x] : null;
  const hoveredName = livingFirst(map.entities).find(
    (entity) => entity.x === hovered?.x && entity.y === hovered?.y,
  )?.name;
  const click = async (point: Point) => {
    const occupant = livingFirst(map.entities).find(
      (entity) =>
        point.x >= entity.x &&
        point.x < entity.x + entityFootprint(entity.size) &&
        point.y >= entity.y &&
        point.y < entity.y + entityFootprint(entity.size),
    );
    if (occupant && occupant.id === activePlayer?.id) {
      await armMove(occupant);
      return;
    }
    // A body does not hold its square (#2253): a lit square with one on it is a move, not a measure.
    const stepsOntoBody =
      occupant?.isLiving === false &&
      selected?.id === activePlayer?.id &&
      moves.some((move) => move.x === point.x && move.y === point.y);
    if (occupant && activePlayer && !stepsOntoBody) {
      const response = await request<{
        distanceFeet: number;
        cover: number;
        hasLineOfSight: boolean;
      }>(`/check/${encodeURIComponent(activePlayer.id)}/${encodeURIComponent(occupant.id)}`);
      if (response.ok) setLineOfSight({ from: activePlayer, to: occupant, ...response.data });
      return;
    }
    if (!selected || selected.id !== activePlayer?.id) {
      // Move is not armed: the Move button is the cue, so say so rather than ignore the click.
      if (activePlayer) setHint('Press Move, then choose a square.');
      return;
    }
    if (!moves.some((move) => move.x === point.x && move.y === point.y)) {
      setHint('That square is out of reach.');
      return;
    }
    const encounterId = combatState.activeEncounter?.id;
    if (!encounterId) return;
    try {
      await executeAuthoritativeCombatIntent(
        encounterId,
        { type: 'move', actorId: selected.id, x: point.x, y: point.y },
        'player',
        Date.now(),
        'action_bar',
      );
    } catch (error) {
      const refusal = error instanceof CombatIntentRefusedError ? error.details : undefined;
      const feet = refusal as { needsFeet?: number; hasFeet?: number } | undefined;
      toast.error(
        refusal?.reason === 'insufficient_movement'
          ? `Need ${feet?.needsFeet} ft; ${feet?.hasFeet} ft remains.`
          : refusal?.reason === 'blocked'
            ? 'Something blocks that space.'
            : 'That move is not available.',
      );
      return;
    }
    setMoves([]);
    setSelectedId(null);
    setHint(null);
  };

  const confirmAoE = async () => {
    if (aoeTemplate?.state !== 'player-pending') return;
    // The cast that waits on the area card goes on from here, at the point that the board shows.
    if (confirmPendingSpellArea(aoeTemplate.geometry.origin)) return;
    const response = await request<{ delta?: unknown; error?: string }>('/aoe-cast', {
      method: 'POST',
      body: JSON.stringify({
        phase: 'resolve',
        actorId: aoeTemplate.actorId,
        spellId: aoeTemplate.spellId,
        origin: aoeTemplate.geometry.origin,
        direction: aoeTemplate.geometry.direction,
        slotLevel: aoeTemplate.slotLevel,
      }),
    });
    if (!response.ok) toast.error(response.data.error ?? 'The spell could not be resolved.');
  };

  return (
    <section
      className={cn(
        'shrink-0 rounded-lg border border-infinite-gold/25 bg-infinite-dark/40',
        className,
      )}
      aria-label="Tactical combat"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm text-infinite-gold">
        {toolbarLead}
        {/* Beside the buttons the legend gives way first, down to 7rem; only then do they wrap, so
            the rail's board keeps its height (#2133). */}
        <div className={toolbarLead ? undefined : 'min-w-0 flex-1 basis-28'}>
          <BoardLegend map={map} />
        </div>
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          {aoeTemplate?.state === 'player-pending' && (
            <Button size="sm" onClick={confirmAoE}>
              Confirm spell area
            </Button>
          )}
          <TooltipProvider>
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={collapsed ? 'Expand tactical map' : 'Collapse tactical map'}
                  onClick={() => setCollapsed((value) => !value)}
                >
                  {collapsed ? (
                    <Maximize2 className="h-4 w-4" />
                  ) : (
                    <Minimize2 className="h-4 w-4" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {collapsed ? 'Expand tactical map' : 'Collapse tactical map'}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
      </div>
      {!collapsed && (
        <div className="relative flex min-h-0 flex-1 flex-col px-3 pb-3">
          <TacticalMapCanvas
            className={canvasClassName}
            map={map}
            marks={marks}
            reachable={moves}
            path={previewPath}
            animation={animation}
            los={lineOfSight}
            aoeTemplate={aoeTemplate}
            onAoeOriginChange={(origin) =>
              setAoeTemplate((current) =>
                current?.state === 'player-pending'
                  ? (() => {
                      const dx = origin.x - current.geometry.origin.x;
                      const dy = origin.y - current.geometry.origin.y;
                      return {
                        ...current,
                        geometry: {
                          ...current.geometry,
                          origin,
                          // A translated template remains exactly the same cell shape;
                          // the server recomputes and authorizes it on confirmation.
                          cells: current.geometry.cells
                            .map((cell) => ({ x: cell.x + dx, y: cell.y + dy }))
                            .filter(
                              (cell) =>
                                cell.x >= 0 &&
                                cell.y >= 0 &&
                                cell.x < map.width &&
                                cell.y < map.height,
                            ),
                        },
                      };
                    })()
                  : current,
              )
            }
            onCellClick={click}
            onCellHover={setHovered}
          />
          {hint && (
            // Over the board, not below it: a line below would shrink the rail's board (#2133).
            // A div: the rail's paragraphs are ink on paper, and this one is on the dark board.
            <div
              role="status"
              className="pointer-events-none absolute inset-x-5 top-2 rounded bg-infinite-dark/95 px-2 py-1 text-center text-sm text-white shadow"
            >
              {hint}
            </div>
          )}
          {degradeLine && (
            <p role="status" className="mt-2 text-xs text-infinite-gold">
              {degradeLine}
            </p>
          )}
          {cell && hovered && (
            <div className="pointer-events-none absolute bottom-5 left-5 rounded bg-infinite-dark/95 px-2 py-1 text-xs text-white shadow">
              {cell.terrain.replace('_', ' ')} · cover {cell.cover}
              {cell.terrain === 'difficult' ? ' · difficult terrain' : ''}
              {hoveredName ? ` · ${hoveredName}` : ''}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

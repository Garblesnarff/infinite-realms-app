import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi, afterEach } from 'vitest';

import {
  resetStoryMapState,
  setSessionStoryMapCampaign,
  useOpenStoryMapCampaign,
} from '../../story-map/story-map-state';
import { resetStoryMapCache } from '../../story-map/useStoryMap';
import { consumeMapMoveMode, requestMapMoveMode } from '../../tactical/map-move-mode';
import { setFightBoardExpanded } from '../game-content/fight-board-state';
import { GameLeftPanel } from '../game-content/GameLeftPanel';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';

const combatHolder = vi.hoisted(() => ({
  current: undefined as { state: { isInCombat: boolean } } | undefined,
}));

vi.mock('@/contexts/CombatContext', () => ({
  useOptionalCombat: () => combatHolder.current,
}));

vi.mock('@/infrastructure/api/rest-client', async (importOriginal) => {
  const { storyMapResponse } = await import('../../story-map/__tests__/story-map-response');
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    fetchWithAuth: vi.fn(storyMapResponse),
  };
});

/** #1884: the rail's tactical map; on (the sketch) unless a test turns it off. */
const tacticalHolder = vi.hoisted(() => ({ hasMap: true }));

vi.mock('../overhaul/LeftRailLive', () => ({
  LeftRailLive: () => <div data-testid="left-rail" />,
}));

/**
 * A real TacticalMap shape (tactical-map-state.ts): cells, entities, scene.
 * The sketch reads cells, entities and sceneDescription, so the fixture carries all three.
 */
const testMap = vi.hoisted(() => ({
  id: 'map',
  sessionId: 's',
  width: 3,
  height: 2,
  cells: [
    [
      { terrain: 'wall', blocksMovement: true, blocksSight: true, cover: 3, elevation: 0 },
      { terrain: 'floor', blocksMovement: false, blocksSight: false, cover: 0, elevation: 0 },
      { terrain: 'water', blocksMovement: false, blocksSight: false, cover: 0, elevation: 0 },
    ],
    [
      { terrain: 'floor', blocksMovement: false, blocksSight: false, cover: 0, elevation: 0 },
      { terrain: 'door_open', blocksMovement: false, blocksSight: false, cover: 0, elevation: 0 },
      { terrain: 'floor', blocksMovement: false, blocksSight: false, cover: 0, elevation: 0 },
    ],
  ],
  entities: [
    { id: 'pc-1', x: 1, y: 0, size: 'medium', type: 'pc', speedFeet: 30, movementRemaining: 30 },
    {
      id: 'm-1',
      x: 2,
      y: 1,
      size: 'medium',
      type: 'monster',
      speedFeet: 30,
      movementRemaining: 30,
    },
  ],
  round: 1,
  sceneDescription: 'A damp cellar.',
}));
vi.mock('../../tactical/TacticalMapProvider', () => ({
  useTacticalMapContext: () => (tacticalHolder.hasMap ? { map: testMap } : null),
}));
vi.mock('../../tactical/TacticalMapBoard', () => ({
  TacticalMapBoard: ({ canvasClassName }: { canvasClassName?: string }) => (
    <div data-testid="tactical-map-board" data-canvas={canvasClassName}>
      <canvas />
    </div>
  ),
}));

describe('GameLeftPanel tactical map (#2252)', () => {
  afterEach(() => {
    combatHolder.current = undefined;
    act(() => setFightBoardExpanded(false));
  });

  it("#1883: the plaque's request opens the board at full size; Escape closes it", () => {
    combatHolder.current = { state: { isInCombat: true } };
    render(
      <GameLeftPanel sessionId="s" isCollapsed={false} onToggle={vi.fn()} onOpenSheet={vi.fn()} />,
    );
    expect(
      screen.queryByRole('dialog', { name: 'Tactical map', hidden: true }),
    ).not.toBeInTheDocument();
    act(() => setFightBoardExpanded(true));
    const dialog = screen.getByRole('dialog', { name: 'Tactical map', hidden: true });
    expect(screen.getByTestId('tactical-map-board')).toHaveAttribute(
      'data-canvas',
      'h-full min-h-0 flex-1',
    );
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: 'Tactical map', hidden: true }),
    ).not.toBeInTheDocument();
  });

  it('#2133: Move leaves the rail board where it is while the rail can draw it', () => {
    combatHolder.current = { state: { isInCombat: true } };
    render(
      <GameLeftPanel sessionId="s" isCollapsed={false} onToggle={vi.fn()} onOpenSheet={vi.fn()} />,
    );
    act(() => requestMapMoveMode());
    expect(screen.getByTestId('tactical-map-board')).toBeInTheDocument();
    expect(
      screen.queryByRole('dialog', { name: 'Tactical map', hidden: true }),
    ).not.toBeInTheDocument();
    act(() => consumeMapMoveMode());
  });

  it('#2133: Move opens the full board where the rail is too short to draw one', () => {
    combatHolder.current = { state: { isInCombat: true } };
    // jsdom has no layout: give the 3x2 board a box with 10 px squares, under the 18 px minimum.
    const box = vi
      .spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ width: 30, height: 20 } as DOMRect);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly measure: () => void) {}
        observe(): void {
          this.measure();
        }
        disconnect(): void {}
      },
    );
    try {
      render(
        <GameLeftPanel
          sessionId="s"
          isCollapsed={false}
          onToggle={vi.fn()}
          onOpenSheet={vi.fn()}
        />,
      );
      expect(screen.getByText('Open the board')).toBeInTheDocument();
      expect(screen.queryByTestId('tactical-map-board')).toBeNull();

      act(() => requestMapMoveMode());

      expect(screen.getByRole('dialog', { name: 'Tactical map', hidden: true })).toContainElement(
        screen.getByTestId('tactical-map-board'),
      );
    } finally {
      act(() => consumeMapMoveMode());
      box.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('#1953: opened from the plaque, focus moves into the board and Escape from outside closes it', () => {
    combatHolder.current = { state: { isInCombat: true } };
    const plaque = document.createElement('button');
    plaque.textContent = 'Open fight board';
    document.body.append(plaque);
    render(
      <GameLeftPanel sessionId="s" isCollapsed={false} onToggle={vi.fn()} onOpenSheet={vi.fn()} />,
    );
    plaque.focus();
    // The plaque's "Open fight board" sets the shared flag; it is outside the rail's tree.
    act(() => setFightBoardExpanded(true));
    const dialog = screen.getByRole('dialog', { name: 'Tactical map', hidden: true });
    expect(dialog).toHaveFocus();

    // Hark's case: the key is pressed with focus outside the board.
    plaque.focus();
    fireEvent.keyDown(plaque, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: 'Tactical map', hidden: true }),
    ).not.toBeInTheDocument();

    // Closed, the board no longer listens: Escape changes nothing and nothing throws.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: 'Tactical map', hidden: true }),
    ).not.toBeInTheDocument();
    plaque.remove();
  });

  it('puts the character rail before the map sketch', () => {
    render(
      <GameLeftPanel sessionId="s" isCollapsed={false} onToggle={vi.fn()} onOpenSheet={vi.fn()} />,
    );

    const sketch = screen.getByRole('img', { name: 'Map sketch', hidden: true });
    expect(screen.getByTestId('left-rail').compareDocumentPosition(sketch)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('places the character before the map in the Table look, including DOM order', () => {
    // The battle grid only renders in a fight: pin combat on for this render.
    combatHolder.current = { state: { isInCombat: true } };
    render(
      <GameLeftPanel sessionId="s" isCollapsed={false} onToggle={vi.fn()} onOpenSheet={vi.fn()} />,
    );
    const board = screen.getByTestId('tactical-map-board');
    expect(screen.getByTestId('left-rail').compareDocumentPosition(board)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('expands the existing Table map and closes it with Escape', () => {
    // The expand control lives on the battle grid, so this render is a fight.
    combatHolder.current = { state: { isInCombat: true } };
    render(
      <GameLeftPanel sessionId="s" isCollapsed={false} onToggle={vi.fn()} onOpenSheet={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open full map →', hidden: true }));
    expect(screen.getByRole('dialog', { name: 'Tactical map', hidden: true })).toBeInTheDocument();
    expect(screen.getAllByTestId('tactical-map-board')).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Tactical map', hidden: true }), {
      key: 'Escape',
    });
    expect(
      screen.queryByRole('dialog', { name: 'Tactical map', hidden: true }),
    ).not.toBeInTheDocument();
  });

  it('draws the chat-mode sketch when no fight is running', () => {
    render(
      <GameLeftPanel sessionId="s" isCollapsed={false} onToggle={vi.fn()} onOpenSheet={vi.fn()} />,
    );

    expect(screen.getByText('MAP SKETCH')).toBeInTheDocument();
    expect(screen.queryByTestId('tactical-map-board')).not.toBeInTheDocument();
    expect(screen.getByTestId('left-rail')).toBeInTheDocument();
  });

  it('shows the map as a MAP SKETCH in chat mode, and the battle grid in combat', () => {
    // Chat mode draws the sketch. A fight draws the battle grid. Combat is the only gate.
    const { unmount } = render(
      <GameLeftPanel sessionId="s" isCollapsed={false} onToggle={vi.fn()} onOpenSheet={vi.fn()} />,
    );
    const sketch = screen.getByRole('img', { name: 'Map sketch', hidden: true });
    expect(sketch).toBeInTheDocument();
    expect(screen.getByText('MAP SKETCH')).toBeInTheDocument();
    expect(screen.getByText('A damp cellar.')).toBeInTheDocument();
    expect(sketch.querySelectorAll('circle')).toHaveLength(2);
    expect(screen.queryByTestId('tactical-map-board')).not.toBeInTheDocument();
    unmount();

    combatHolder.current = { state: { isInCombat: true } };
    render(
      <GameLeftPanel sessionId="s" isCollapsed={false} onToggle={vi.fn()} onOpenSheet={vi.fn()} />,
    );
    expect(screen.queryByText('MAP SKETCH')).not.toBeInTheDocument();
    expect(screen.getByTestId('tactical-map-board')).toBeInTheDocument();
  });
});

describe('GameLeftPanel region map offer (#1884)', () => {
  afterEach(() => {
    combatHolder.current = undefined;
    tacticalHolder.hasMap = true;
    act(() => resetStoryMapState());
    resetStoryMapCache();
  });

  const renderRail = (): ReturnType<typeof render> =>
    render(
      <GameLeftPanel sessionId="s" isCollapsed={false} onToggle={vi.fn()} onOpenSheet={vi.fn()} />,
    );

  it('out of a fight with no tactical map, offers the region map and the current place', async () => {
    tacticalHolder.hasMap = false;
    act(() => setSessionStoryMapCampaign('campaign-1884'));
    renderRail();
    const open = await screen.findByRole('button', { name: 'Open region map', hidden: true });
    expect(screen.getByText('You are at Old Toll Bridge')).toBeInTheDocument();
    expect(screen.queryByText('Map unavailable')).not.toBeInTheDocument();
    const opened = renderHook(() => useOpenStoryMapCampaign());
    fireEvent.click(open);
    expect(opened.result.current).toBe('campaign-1884');
  });

  it('out of a fight with a map sketch, offers the region map under the sketch', async () => {
    act(() => setSessionStoryMapCampaign('campaign-1884'));
    renderRail();
    const open = await screen.findByRole('button', { name: 'Open region map', hidden: true });
    const sketch = screen.getByRole('img', { name: 'Map sketch', hidden: true });
    expect(sketch.compareDocumentPosition(open)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('a campaign with no story map keeps "Map unavailable"', async () => {
    tacticalHolder.hasMap = false;
    act(() => setSessionStoryMapCampaign('no-map'));
    renderRail();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByText('Map unavailable')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Open region map', hidden: true }),
    ).not.toBeInTheDocument();
  });

  it('while the map request is open, shows no "Map unavailable", then the offer', async () => {
    tacticalHolder.hasMap = false;
    const { storyMapResponse } = await import('../../story-map/__tests__/story-map-response');
    let answer!: () => void;
    vi.mocked(fetchWithAuth).mockImplementationOnce(
      (url) =>
        new Promise((resolve) => {
          answer = () => resolve(storyMapResponse(String(url)));
        }),
    );
    act(() => setSessionStoryMapCampaign('campaign-1884'));
    renderRail();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fetchWithAuth).toHaveBeenCalledWith('/v1/story-map/campaign-1884');
    expect(screen.queryByText('Map unavailable')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Open region map', hidden: true }),
    ).not.toBeInTheDocument();

    await act(async () => answer());
    expect(
      await screen.findByRole('button', { name: 'Open region map', hidden: true }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Map unavailable')).not.toBeInTheDocument();
  });

  it('a map request that fails shows "Map unavailable"', async () => {
    tacticalHolder.hasMap = false;
    vi.mocked(fetchWithAuth).mockRejectedValueOnce(new Error('network down'));
    act(() => setSessionStoryMapCampaign('campaign-failed'));
    renderRail();
    expect(await screen.findByText('Map unavailable')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Open region map', hidden: true }),
    ).not.toBeInTheDocument();
  });

  it('a session with no map campaign keeps "Map unavailable"', () => {
    tacticalHolder.hasMap = false;
    renderRail();
    expect(screen.getByText('Map unavailable')).toBeInTheDocument();
  });

  it('in a fight, the rail offers no region map', async () => {
    tacticalHolder.hasMap = false;
    combatHolder.current = { state: { isInCombat: true } };
    act(() => setSessionStoryMapCampaign('campaign-1884'));
    renderRail();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByText('Map unavailable')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Open region map', hidden: true }),
    ).not.toBeInTheDocument();
  });
});

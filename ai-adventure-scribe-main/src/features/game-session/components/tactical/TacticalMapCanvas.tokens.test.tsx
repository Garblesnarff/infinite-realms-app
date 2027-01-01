/**
 * #1974: the fight board centres the grid in its box, labels skip a leading
 * article, and the hero token is a diamond rather than a recolored circle.
 */
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TacticalMapCanvas } from './TacticalMapCanvas';

import type { TacticalMap } from './tactical-map-state';

const calls = {
  fillRect: [] as number[][],
  arc: 0,
  moveTo: [] as number[][],
  fillText: [] as string[],
};

beforeEach(() => {
  calls.fillRect = [];
  calls.arc = 0;
  calls.moveTo = [];
  calls.fillText = [];
  HTMLCanvasElement.prototype.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 400,
      bottom: 200,
      width: 400,
      height: 200,
      toJSON() {},
    }) as DOMRect;
  HTMLCanvasElement.prototype.getContext = vi.fn(
    () =>
      ({
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        fillRect: (...args: number[]) => calls.fillRect.push(args),
        beginPath: vi.fn(),
        moveTo: (...args: number[]) => calls.moveTo.push(args),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        stroke: vi.fn(),
        arc: () => {
          calls.arc += 1;
        },
        fill: vi.fn(),
        strokeRect: vi.fn(),
        fillText: (text: string) => calls.fillText.push(text),
        setLineDash: vi.fn(),
      }) as unknown as CanvasRenderingContext2D,
  ) as never;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const cell = () => ({
  terrain: 'floor' as const,
  blocksMovement: false,
  blocksSight: false,
  cover: 0 as const,
  elevation: 0,
});

const map = (): TacticalMap => ({
  id: 'm',
  sessionId: 's',
  width: 2,
  height: 2,
  round: 1,
  sceneDescription: 'hall',
  cells: [
    [cell(), cell()],
    [cell(), cell()],
  ],
  entities: [
    {
      id: 'hero',
      name: 'Bram',
      x: 0,
      y: 0,
      size: 'medium',
      type: 'pc',
      speedFeet: 30,
      movementRemaining: 30,
    },
    {
      id: 'g1',
      name: 'The Gaunt Figure 1',
      x: 1,
      y: 0,
      size: 'medium',
      type: 'monster',
      speedFeet: 30,
      movementRemaining: 30,
    },
    {
      id: 'g2',
      name: 'The Gaunt Figure 2',
      x: 0,
      y: 1,
      size: 'medium',
      type: 'monster',
      speedFeet: 30,
      movementRemaining: 30,
    },
  ],
});

describe('TacticalMapCanvas fight board (#1974)', () => {
  it('centres the grid, labels G1 and G2, and draws the hero as a diamond', () => {
    render(<TacticalMapCanvas map={map()} onCellClick={() => {}} />);
    const cells = calls.fillRect.filter((args) => args[2] === 100 && args[3] === 100);
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.every((args) => args[0] === 100 || args[0] === 200)).toBe(true);
    expect(calls.fillText).toEqual(expect.arrayContaining(['BR', 'G1', 'G2']));
    expect(calls.fillText).not.toContain('TH');
    expect(calls.moveTo).toEqual(expect.arrayContaining([[150, 15]]));
    expect(calls.arc).toBe(2);
  });

  it('draws a body under the creature that stands on it, and keeps every label (#2253)', () => {
    const [hero, first, second] = map().entities;
    const body = { ...first!, x: 0, isLiving: false };
    render(
      <TacticalMapCanvas
        map={{ ...map(), entities: [hero!, body, second!] }}
        onCellClick={() => {}}
      />,
    );
    expect(calls.fillText.slice(-3)).toEqual(['G1', 'BR', 'G2']);
  });
});

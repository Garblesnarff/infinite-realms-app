import { act, render, waitFor } from '@testing-library/react';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const view = vi.hoisted(() => ({
  scene: null as unknown,
  camera: null as unknown,
  canvasWidth: 0,
}));

vi.mock('three', async () => {
  const actual = await vi.importActual<typeof THREE>('three');
  class FakeWebGLRenderer {
    domElement = document.createElement('canvas');
    shadowMap = { enabled: false, type: undefined };

    setPixelRatio(): void {}

    getPixelRatio(): number {
      return 1;
    }

    setSize(width: number): void {
      view.canvasWidth = width;
    }

    render(scene: unknown, camera: unknown): void {
      view.scene = scene;
      view.camera = camera;
    }

    dispose(): void {}
  }
  return { ...actual, WebGLRenderer: FakeWebGLRenderer };
});

vi.mock('howler', () => ({ Howl: vi.fn() }));

import { makeDie, type DieType } from '../diceShapes';
import { PhysicsDiceBox } from '../PhysicsDiceBox';

import type { DiceRollResult } from '@/services/dice/DiceEngine';

import { DiceEngine } from '@/services/dice/DiceEngine';

const HEIGHT = 150;
// Canvas widths measured in Chromium on the roll tray. At 1920x959 the roll
// column shows a scrollbar while the result is up, and 196 px becomes 181 px.
const DESKTOP = 196;
const DESKTOP_WITH_SCROLLBAR = 181;
const TRAYS = [
  { window: 390, width: 320 },
  { window: 960, width: 706 },
  { window: 1920, width: DESKTOP },
  { window: 1920, width: DESKTOP_WITH_SCROLLBAR },
];

const SEEDS = [1, 77, 2107, 48611, 900001];

let mountWidth = 0;
let seed = 0;
let notifyResize: () => void = () => {};

interface Outline {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function restingDice(): THREE.Mesh[] {
  const scene = view.scene as THREE.Scene | null;
  return (scene?.children ?? []).filter(
    (child): child is THREE.Mesh => child instanceof THREE.Mesh && child.castShadow,
  );
}

/** Project every vertex of the drawn mesh through the camera the component drew with. */
function outline(mesh: THREE.Mesh): Outline {
  const camera = view.camera as THREE.OrthographicCamera;
  camera.updateMatrixWorld();
  mesh.updateMatrixWorld();
  const positions = mesh.geometry.getAttribute('position');
  const points = Array.from({ length: positions.count }, (_, i) =>
    new THREE.Vector3()
      .fromBufferAttribute(positions, i)
      .applyMatrix4(mesh.matrixWorld)
      .project(camera),
  );
  const xs = points.map((point) => ((point.x + 1) * view.canvasWidth) / 2);
  const ys = points.map((point) => ((1 - point.y) * HEIGHT) / 2);
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
}

function expectReadable(outlines: Outline[], label: string, minimum = 44): void {
  // The card clips whatever part of the canvas is wider than its mount.
  expect(view.canvasWidth, label).toBe(mountWidth);
  outlines.forEach((die, index) => {
    expect(die.left, label).toBeGreaterThanOrEqual(0);
    expect(die.top, label).toBeGreaterThanOrEqual(0);
    expect(die.right, label).toBeLessThanOrEqual(mountWidth);
    expect(die.bottom, label).toBeLessThanOrEqual(HEIGHT);
    expect(die.right - die.left, label).toBeGreaterThanOrEqual(minimum);
    expect(die.bottom - die.top, label).toBeGreaterThanOrEqual(minimum);
    outlines.slice(index + 1).forEach((other) => {
      const gap = Math.max(
        die.left - other.right,
        other.left - die.right,
        die.top - other.bottom,
        other.top - die.bottom,
      );
      expect(gap, label).toBeGreaterThan(0);
    });
  });
}

async function settle(result: DiceRollResult): Promise<() => void> {
  view.scene = null;
  const onSettled = vi.fn();
  const mounted = render(
    <PhysicsDiceBox
      result={result}
      isRolling={false}
      showAnimation
      height={HEIGHT}
      onSettled={onSettled}
    />,
  );
  await waitFor(() => expect(onSettled).toHaveBeenCalledOnce(), { interval: 5 });
  await waitFor(() => expect(restingDice().length).toBeGreaterThan(0), { interval: 5 });
  return mounted.unmount;
}

function readFace(mesh: THREE.Mesh, type: DieType, tens = false): number {
  return makeDie(type, 1, tens).readResult(mesh.quaternion);
}

describe('dice at rest in the mounted tray (#2107)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => mountWidth);
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          notifyResize = callback;
        }

        observe(): void {}

        disconnect(): void {}
      },
    );
    // Repeatable throws: the tray and the dice engine both draw from Math.random.
    seed = SEEDS[0];
    vi.spyOn(Math, 'random').mockImplementation(() => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe.each(TRAYS)('$width px tray, $window px window', ({ width }) => {
    it.each(['1d100', '2d4', '2d6', '2d8', '2d10', '2d12', '2d20'])(
      'rests a %s pair apart, whole and 44 px or more',
      async (expression) => {
        mountWidth = width;
        for (const start of SEEDS) {
          seed = start;
          for (let attempt = 0; attempt < 4; attempt += 1) {
            const unmount = await settle(DiceEngine.roll(expression));
            const outlines = restingDice().map(outline);
            expect(outlines).toHaveLength(2);
            expectReadable(outlines, `${expression} seed ${start} throw ${attempt}`);
            unmount();
          }
        }
      },
    );

    it.each(['1d4', '1d6', '1d8', '1d10', '1d12', '1d20'])(
      'rests a single %s whole and 44 px or more',
      async (expression) => {
        mountWidth = width;
        for (const start of SEEDS) {
          seed = start;
          const unmount = await settle(DiceEngine.roll(expression));
          expectReadable(restingDice().map(outline), `${expression} seed ${start}`);
          unmount();
        }
      },
    );

    it('keeps three dice apart and whole', async () => {
      mountWidth = width;
      for (const start of SEEDS) {
        seed = start;
        const unmount = await settle(DiceEngine.roll('3d6'));
        const outlines = restingDice().map(outline);
        expect(outlines).toHaveLength(3);
        // Three 44 px dice do not fit side by side in the desktop tray.
        expectReadable(outlines, `3d6 seed ${start}`, width < 200 ? 32 : 44);
        unmount();
      }
    });
  });

  it.each(['1d100', '2d6', '2d8', '1d20'])(
    'refits a settled %s when a scrollbar narrows the tray',
    async (expression) => {
      for (const start of SEEDS) {
        seed = start;
        mountWidth = DESKTOP;
        const unmount = await settle(DiceEngine.roll(expression));
        mountWidth = DESKTOP_WITH_SCROLLBAR;
        act(() => notifyResize());
        expectReadable(restingDice().map(outline), `${expression} seed ${start}`);
        unmount();
      }
    },
  );

  it('does not shrink a pair for rolled dice that have no solid', async () => {
    mountWidth = DESKTOP_WITH_SCROLLBAR;
    for (const start of SEEDS) {
      seed = start;
      const unmount = await settle(DiceEngine.roll('2d6+2d3'));
      const outlines = restingDice().map(outline);
      expect(outlines).toHaveLength(2);
      expectReadable(outlines, `2d6+2d3 seed ${start}`);
      unmount();
    }
  });

  it.each([1, 7, 42, 90, 100])('shows the engine value %i on the d100 pair', async (value) => {
    mountWidth = DESKTOP_WITH_SCROLLBAR;
    const rolled = DiceEngine.roll('1d100');
    const unmount = await settle({
      ...rolled,
      total: value,
      naturalRoll: value,
      rolls: [{ ...rolled.rolls[0], value }],
    });
    const [tens, units] = restingDice();
    const shown = readFace(tens, 'd10', true) + readFace(units, 'd10');
    expect(shown === 0 ? 100 : shown).toBe(value);
    unmount();
  });
});

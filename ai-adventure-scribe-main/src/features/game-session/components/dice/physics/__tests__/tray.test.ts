import { expect, it, vi } from 'vitest';

import { DiceTray } from '../candleTray';
import { makeDie } from '../diceShapes';

import type * as THREE from 'three';

it('holds the candle steady in reduced motion and grounds only low dice', () => {
  const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);
  try {
    const tray = new DiceTray();
    tray.resize(20, 9);
    const die = makeDie('d20');
    tray.update(10, true, [{ die }]);
    const light = tray.candle.intensity;
    const shadow = tray.group.children.at(-1) as THREE.Mesh;
    expect(shadow.visible).toBe(true);
    die.mesh.position.y = 4;
    tray.update(270, true, [{ die }]);
    expect(tray.candle.intensity).toBe(light);
    expect(shadow.visible).toBe(false);
    tray.update(270, false, []);
    expect(tray.candle.intensity).not.toBe(light);
    const dispose = vi.spyOn(shadow.geometry, 'dispose');
    tray.dispose();
    expect(dispose).toHaveBeenCalledOnce();
  } finally {
    spy.mockRestore();
  }
});

it('matches all four collision planes to the inside edges of the rendered rails', () => {
  const tray = new DiceTray();
  try {
    for (const [width, depth] of [
      [20.8, 8.54],
      [51.2, 8.54],
    ]) {
      const bounds = tray.resize(width, depth);
      const rails = tray.group.children.slice(2, 6);
      for (const rail of rails) {
        const x = rail.position.x;
        const z = rail.position.z;
        expect(Math.abs(x || z) - rail.scale.z / 2).toBeCloseTo(
          x ? bounds.halfWidth : bounds.halfDepth,
        );
      }
    }
  } finally {
    tray.dispose();
  }
});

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

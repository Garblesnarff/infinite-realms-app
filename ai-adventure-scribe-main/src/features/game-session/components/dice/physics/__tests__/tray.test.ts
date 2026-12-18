import * as THREE from 'three';
import { expect, it, vi } from 'vitest';

import { DiceTray, farWallInset, trayHalfHeight } from '../candleTray';
import { makeDie } from '../diceShapes';
import { makeSimWorld } from '../PhysicsDiceBox';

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

it.each([390, 960])('keeps a resting die large and clear of the far rail at %i px', (width) => {
  const tray = new DiceTray();
  const height = 150;
  const aspect = width / height;
  const halfHeight = trayHalfHeight(aspect, 1);
  const camera = new THREE.OrthographicCamera(
    -halfHeight * aspect,
    halfHeight * aspect,
    halfHeight,
    -halfHeight,
  );
  camera.position.set(0, 24, 9);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  try {
    const bounds = tray.resize(
      camera.right * 2,
      (2 * halfHeight * camera.position.length()) / camera.position.y,
      farWallInset(camera.position),
    );
    const { world } = makeSimWorld(bounds);
    const far = Math.min(...world.bodies.map((body) => body.position.z));
    const near = Math.max(...world.bodies.map((body) => body.position.z));
    const screenY = (y: number, z: number): number =>
      ((1 - new THREE.Vector3(0, y, z).project(camera).y) * height) / 2;
    expect(near).toBeCloseTo(bounds.halfDepth);
    expect(screenY(2 * 0.95 * 1.2, far)).toBeGreaterThanOrEqual(
      screenY(0, -bounds.halfDepth) - 1e-6,
    );
    // Even a face-aligned cube presents its depth plus its vertical side.
    const edge = 0.95 * 1.15;
    expect(screenY(0, edge) - screenY(edge, 0)).toBeGreaterThanOrEqual(44);
    expect(trayHalfHeight(aspect, 2)).toBe(halfHeight);
    expect(trayHalfHeight(aspect, 12)).toBeGreaterThan(halfHeight);
  } finally {
    tray.dispose();
  }
});

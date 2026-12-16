import * as THREE from 'three';
import { expect, it, vi } from 'vitest';

import { makeDie } from '../diceShapes';
import { applySkin, tableReflection } from '../diceSkins';

it('changes the real die finish without changing its orientation, labels or discarded state', () => {
  const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);
  try {
    const { mesh } = makeDie('d20');
    const original = mesh.quaternion.clone();
    const material = mesh.material as THREE.MeshStandardMaterial;
    material.opacity = 0.38;
    const dispose = vi.spyOn(material, 'dispose');
    for (const skin of ['brass', 'navy', 'bone', 'foe'] as const) {
      applySkin(mesh, skin);
      const next = mesh.material as THREE.MeshPhysicalMaterial;
      expect(next).toBeInstanceOf(THREE.MeshPhysicalMaterial);
      expect(next.map).toBe(material.map);
      expect(next.opacity).toBe(0.38);
      expect(mesh.quaternion.equals(original)).toBe(true);
      if (skin === 'brass') expect(next.metalness).toBeGreaterThan(0.8);
      if (skin === 'bone') expect(next.roughness).toBeGreaterThan(0.5);
      if (skin === 'navy' || skin === 'foe') expect(next.clearcoat).toBe(1);
    }
    expect(dispose).toHaveBeenCalledOnce();
    expect(tableReflection().mapping).toBe(THREE.EquirectangularReflectionMapping);
  } finally {
    spy.mockRestore();
  }
});

it('preserves highlight radiance above white and a dark horizon in the generated environment', () => {
  const reflection = tableReflection();
  try {
    expect(reflection.type).toBe(THREE.HalfFloatType);
    const { width, height, data } = reflection.image;
    if (!(data instanceof Uint16Array)) throw new Error('Missing half-float reflection data');
    const radiance = (x: number, y: number, channel: number): number =>
      THREE.DataUtils.fromHalfFloat(data[(y * width + x) * 4 + channel]);
    const row = Math.floor(height * 0.67);
    const samples = Array.from({ length: width }, (_, x) => radiance(x, row, 0));
    expect(Math.max(...samples)).toBeGreaterThan(1);
    expect(Math.min(...samples)).toBeLessThan(1);
    expect(radiance(0, height / 2, 0)).toBeCloseTo(radiance(width - 1, height / 2, 0), 2);
  } finally {
    reflection.dispose();
  }
});

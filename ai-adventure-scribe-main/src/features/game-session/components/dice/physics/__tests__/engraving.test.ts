import * as THREE from 'three';
import { expect, it, vi } from 'vitest';

import { makeDie } from '../diceShapes';

it.each(['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100'] as const)(
  'builds a closed bevelled %s with relief and no floating labels',
  (type) => {
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);
    try {
      const { mesh, shape } = makeDie(type);
      expect(mesh.children).toHaveLength(0);
      const material = mesh.material as THREE.MeshStandardMaterial;
      expect(material.bumpMap).toBeInstanceOf(THREE.CanvasTexture);
      expect(material.map).toBe(material.bumpMap);
      const p = mesh.geometry.attributes.position;
      const edges = new Map<string, number>();
      for (let i = 0; i < p.count; i++) {
        const point = (j: number): string =>
          new THREE.Vector3().fromBufferAttribute(p, j).toArray().join(',');
        const edge = [point(i), point(i % 3 === 2 ? i - 2 : i + 1)].sort().join('|');
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
      }
      expect(new Set(edges.values())).toEqual(new Set([2]));
      expect(shape.faces.length).toBe(Number(type.slice(1)) === 100 ? 10 : Number(type.slice(1)));
    } finally {
      spy.mockRestore();
    }
  },
);

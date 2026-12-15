import * as THREE from 'three';

import type { DieType } from './diceShapes';

type Point = THREE.Vector3;
interface Face {
  normal: Point;
  corners: Point[];
  centroid: Point;
}

const tile = 128;

/** One atlas doubles as relief and pigment. Dark strokes sit below the polished field. */
export function engrave(type: DieType, faces: Face[], labels: string[]): THREE.Mesh {
  const grid = Math.ceil(Math.sqrt(faces.length));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = grid * tile;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  const positions: number[] = [];
  const uv: number[] = [];
  let rimScale = 0;
  faces.forEach(({ normal, corners, centroid }, index) => {
    const pole = corners.reduce((a, b) => (Math.abs(a.z) >= Math.abs(b.z) ? a : b));
    const up = pole.clone().sub(centroid).normalize();
    if (type === 'd6') up.applyAxisAngle(normal, Math.PI / 4);
    const right = up.clone().cross(normal);
    const angle = (p: Point): number => {
      const offset = p.clone().sub(centroid);
      return Math.atan2(offset.dot(up), offset.dot(right));
    };
    corners.sort((a, b) => angle(a) - angle(b));
    const scale = 0.46 / Math.max(...corners.map((p) => p.distanceTo(centroid)));
    const col = index % grid;
    const row = Math.floor(index / grid);
    const vertex = (p: Point): void => {
      positions.push(p.x, p.y, p.z);
      const v = p.clone().sub(centroid);
      uv.push(
        (col + 0.5 + scale * v.dot(right)) / grid,
        1 - (row + 0.5 - scale * v.dot(up)) / grid,
      );
    };
    // The two facets of a chamfer meet at the same contracted edge on both faces.
    const inset = corners.map((p) => p.clone().lerp(centroid, 0.105));
    // Stay inside the dihedral half-angle. Use one scale for the whole solid
    // so shared edges coincide exactly, including the two unequal kite edges.
    if (!rimScale) {
      const midpoint = corners[0].clone().lerp(corners[1], 0.5);
      rimScale =
        type === 'd10' || type === 'd100'
          ? 0.99
          : 1 - 0.105 * 0.5 * (1 - centroid.lengthSq() / midpoint.lengthSq());
    }
    const rim = corners.map((p) => p.clone().multiplyScalar(rimScale));
    corners.forEach((_, i) => {
      const j = (i + 1) % corners.length;
      [centroid, inset[i], inset[j], inset[i], rim[i], rim[j], inset[i], rim[j], inset[j]].forEach(
        vertex,
      );
    });
    if (!ctx) return;
    ctx.save();
    ctx.translate((col + 0.5) * tile, (row + 0.5) * tile);
    ctx.fillStyle = '#160e09';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = labels[index];
    if (type === 'd4') {
      corners.forEach((p) => {
        // topIndex reads the downward normal opposite the winning vertex.
        const opposite = faces.findIndex((f) => f.normal.dot(p) < -0.999 * p.length());
        ctx.save();
        ctx.rotate(Math.PI / 2 - angle(p));
        ctx.font = 'bold 25px Georgia, serif';
        ctx.fillText(labels[opposite], 0, -28);
        ctx.restore();
      });
    } else if (type === 'd6') {
      const count = Number(label);
      const pip = (x: number, y: number): void => {
        ctx.beginPath();
        ctx.arc(x, y, 6.5, 0, Math.PI * 2);
        ctx.fill();
      };
      if (count % 2) pip(0, 0);
      for (const sign of [-1, 1]) {
        if (count >= 2) pip(21 * sign, 21 * sign);
        if (count >= 4) pip(21 * sign, -21 * sign);
        if (count === 6) pip(21 * sign, 0);
      }
    } else {
      const triangular = corners.length === 3;
      const size = triangular ? 44 : 54;
      ctx.font = 'bold ' + size + 'px Georgia, serif';
      ctx.fillText(label, 0, triangular ? 8 : 1, triangular ? 35 : corners.length === 4 ? 41 : 52);
      if (label === '6' || label === '9') ctx.fillRect(-8, triangular ? 22 : 21, 16, 3);
    }
    ctx.restore();
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.computeVertexNormals();
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const material = new THREE.MeshStandardMaterial({
    map,
    bumpMap: map,
    bumpScale: 0.015,
    color: 0xcfa862,
    roughness: 0.36,
    metalness: 0.45,
  });
  return new THREE.Mesh(geometry, material);
}

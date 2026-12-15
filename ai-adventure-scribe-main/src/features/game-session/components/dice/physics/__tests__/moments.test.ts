import * as THREE from 'three';
import { expect, it } from 'vitest';

import { naturalDie } from '../../naturalDie';
import { RollMoment } from '../rollMoment';

import { DiceEngine } from '@/services/dice/DiceEngine';

it('uses only the kept d20, even in a mixed roll', () => {
  const result = DiceEngine.roll('1d20+1d6', { advantage: true });
  const kept = result.rolls.findIndex((r) => r.dice === 20 && r.useInTotal);
  const dropped = result.rolls.find((r) => r.dice === 20 && !r.useInTotal);
  if (!dropped) throw Error('missing dropped die');
  dropped.value = 20;
  result.rolls[kept].value = 7;
  expect(naturalDie(result)).toBe(-1);
  result.rolls[kept].value = 1;
  expect(naturalDie(result)).toBe(kept);
  result.rolls[kept].value = 20;
  expect(naturalDie(result)).toBe(kept);
  dropped.useInTotal = true;
  expect(naturalDie(result)).toBe(-1);
});
it('rattles an unmarked die, lights a win and cancels effects immediately for reduced motion', () => {
  const scene = new THREE.Scene();
  const effects = new RollMoment(scene);
  const canvas = document.createElement('canvas');
  const die = new THREE.Mesh(new THREE.IcosahedronGeometry(), new THREE.MeshStandardMaterial());
  effects.update(100, false, true, canvas);
  expect(scene.children[0].children.filter((c) => c.visible)).toHaveLength(1);
  effects.play(die, true);
  effects.update(performance.now() + 50, false, false, canvas);
  expect(scene.children[0].children.some((c) => c.visible && c instanceof THREE.Points)).toBe(true);
  expect(die.material.emissive.getHex()).not.toBe(0);
  effects.update(performance.now() + 60, true, false, canvas);
  expect(scene.children[0].children.some((c) => c.visible)).toBe(false);
  effects.play(die, false);
  effects.update(performance.now() + 80, false, false, canvas);
  expect(canvas.style.transform).not.toBe('');
  effects.update(performance.now() + 90, true, false, canvas);
  expect(canvas.style.transform).toBe('');
  effects.dispose();
});

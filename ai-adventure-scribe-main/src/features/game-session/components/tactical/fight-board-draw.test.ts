import { describe, expect, it } from 'vitest';

import { cellAtPoint, fightTokenLabels } from './fight-board-draw';

const view = { x: 0, y: 0, zoom: 1 };
const box = { left: 0, top: 0, width: 400, height: 200 };
const map = { width: 2, height: 2 };

describe('fight board draw (#1974)', () => {
  it('hits the centred cell and misses the empty gutter', () => {
    expect(cellAtPoint(box, map, view, 150, 50)).toEqual({ x: 0, y: 0 });
    expect(cellAtPoint(box, map, view, 50, 50)).toBeNull();
  });

  it('centres vertically when the box is taller than the grid', () => {
    const tall = { left: 0, top: 0, width: 200, height: 400 };
    expect(cellAtPoint(tall, map, view, 50, 50)).toBeNull();
    expect(cellAtPoint(tall, map, view, 50, 150)).toEqual({ x: 0, y: 0 });
  });

  it('skips a leading article and keeps numbered creatures apart', () => {
    expect(fightTokenLabels(['Bram', 'The Gaunt Figure 1', 'The Gaunt Figure 2'])).toEqual([
      'BR',
      'G1',
      'G2',
    ]);
    expect(fightTokenLabels(['The Gaunt Figure 1', 'Goblin 1'])).toEqual(['G1', 'G2']);
    expect(fightTokenLabels(['Bram', 'Bram'])).toEqual(['BR', 'BR2']);
  });
});

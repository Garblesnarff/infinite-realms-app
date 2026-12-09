import React from 'react';
import { createRoot } from 'react-dom/client';

import { TacticalMapCanvas } from '../src/features/game-session/components/tactical/TacticalMapCanvas';
import '../src/index.css';

import type { TacticalMap } from '../src/features/game-session/components/tactical/tactical-map-state';

const cell = () => ({
  terrain: 'floor' as const,
  blocksMovement: false,
  blocksSight: false,
  cover: 0 as const,
  elevation: 0,
});

const row = () => [cell(), cell(), cell(), cell(), cell(), cell()];

const map: TacticalMap = {
  id: 'm',
  sessionId: 's',
  width: 6,
  height: 4,
  round: 1,
  sceneDescription: 'The hall',
  cells: [row(), row(), row(), row()],
  entities: [
    {
      id: 'hero',
      name: 'Bram',
      x: 1,
      y: 1,
      size: 'medium',
      type: 'pc',
      speedFeet: 30,
      movementRemaining: 30,
    },
    {
      id: 'g1',
      name: 'The Gaunt Figure 1',
      x: 4,
      y: 1,
      size: 'medium',
      type: 'monster',
      speedFeet: 30,
      movementRemaining: 30,
    },
    {
      id: 'g2',
      name: 'The Gaunt Figure 2',
      x: 4,
      y: 2,
      size: 'medium',
      type: 'monster',
      speedFeet: 30,
      movementRemaining: 30,
    },
  ],
};

createRoot(document.getElementById('root')!).render(
  <div className="ir-app min-h-screen bg-[#070b14] p-6 text-[#f6e3b8]">
    <h1 className="mb-3 font-heading text-xl">Full-size fight board</h1>
    <div data-shot="fight-board" className="h-[70vh] w-full">
      <TacticalMapCanvas map={map} onCellClick={() => undefined} className="h-full" />
    </div>
  </div>,
);

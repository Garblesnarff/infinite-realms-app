import type { SubmittedCombatIntent } from './combat-intent-service.js';

export interface ConfirmedSmiteHit {
  actorId: string;
  attackRoll: number;
  autoRolled: boolean;
  bothDice?: [number, number];
  blessDie: number;
  attackBonus: number;
  targetAC: number;
  weaponId: string;
  version: number;
}

export class SmiteChoiceRequired extends Error {
  constructor(
    readonly hit: ConfirmedSmiteHit,
    readonly slotLevels: number[],
  ) {
    super('Choose whether to spend a spell slot on Divine Smite.');
  }
}

export interface SmiteContinuation {
  userId: string;
  intent: Extract<SubmittedCombatIntent, { type: 'attack' }>;
  hit: ConfirmedSmiteHit;
  slotLevels: number[];
}

export function resumeSmite(continuation: SmiteContinuation, slot?: number) {
  return {
    ...continuation.intent,
    offerSmite: undefined,
    expectedVersion: continuation.hit.version,
    confirmedSmiteHit: continuation.hit,
    divineSmiteSlotLevel: slot,
  };
}

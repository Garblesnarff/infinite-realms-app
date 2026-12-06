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

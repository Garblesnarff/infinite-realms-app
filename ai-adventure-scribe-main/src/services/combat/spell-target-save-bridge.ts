import logger from '@/lib/logger';

/** What the target-saves card is told to show. No player die is requested. */
export interface SpellTargetSaveSpec {
  actorLabel: string;
  targetLabel: string;
  spellName: string;
  /** Absent: the spell asks for no save (Sleep). */
  saveAbility?: string;
  /** The caster's spell save DC from the engine, when it could be asked. Shown only if the player wants target numbers. */
  saveDc?: number;
  /** An area spell: who stands in it. The player confirms it before anything is spent (#2271). */
  area?: SpellArea;
}

export interface SpellArea {
  origin: SpellAim;
  foes: string[];
  /** Everybody in the area who is not a foe. The caster is "you". */
  others: string[];
}

export type SpellAim = { x: number; y: number };

/**
 * What the player chose. Cancelling gives the cast up before the engine spends anything. An `aim` is
 * a new point for the area, picked on the board: who stands there is asked again.
 */
export type SpellTargetSaveAnswer = 'continue' | 'cancel' | { aim: SpellAim };

export interface SpellTargetSaveHost {
  present: (spec: SpellTargetSaveSpec, settle: () => void) => () => void;
}

let host: SpellTargetSaveHost | null = null;
let pending: {
  spec: SpellTargetSaveSpec;
  settle: (answer: SpellTargetSaveAnswer) => void;
  dismiss: () => void;
} | null = null;

export function setSpellTargetSaveHost(next: SpellTargetSaveHost | null): void {
  host = next;
}

export const hasSpellTargetSaveHost = (): boolean => host !== null;

export const isSpellAreaCardOpen = (): boolean => !!pending?.spec.area;

/** With no answer given (a new card, or the screen closes) an area is not cast: only a yes casts it. */
export function settlePendingSpellTargetSave(
  answer: SpellTargetSaveAnswer = pending?.spec.area ? 'cancel' : 'continue',
): boolean {
  if (!pending) return false;
  const settled = pending;
  pending = null;
  settled.dismiss();
  settled.settle(answer);
  return true;
}

export const cancelPendingSpellTargetSave = (): boolean => settlePendingSpellTargetSave('cancel');

/** The board's "Confirm spell area". False when no card waits for an area. */
export function confirmPendingSpellArea(aim: SpellAim): boolean {
  const origin = pending?.spec.area?.origin;
  if (!origin) return false;
  const isSame = origin.x === aim.x && origin.y === aim.y;
  return settlePendingSpellTargetSave(isSame ? 'continue' : { aim });
}

/**
 * Shows the "target saves" card and waits for the player to continue.
 *
 * A missing host is not a failed cast: headless callers and tests must still submit the
 * spell, and the engine owns the save. The card is presentation only.
 */
export function requestSpellTargetSave(spec: SpellTargetSaveSpec): Promise<SpellTargetSaveAnswer> {
  if (!host) {
    logger.warn('[SpellSave] no target-save host mounted; submitting without the card');
    return Promise.resolve('continue');
  }
  if (pending) {
    logger.warn('[SpellSave] superseded by a new save card');
    settlePendingSpellTargetSave();
  }
  return new Promise<SpellTargetSaveAnswer>((resolve) => {
    let settled = false;
    let dismissCard = (): void => {};
    const settle = (answer: SpellTargetSaveAnswer): void => {
      if (settled) return;
      settled = true;
      logger.info(
        `[SpellSave] ${typeof answer === 'string' ? answer : 'new aim'} ${spec.spellName} vs ${spec.targetLabel}`,
      );
      resolve(answer);
    };
    pending = { spec, settle, dismiss: () => dismissCard() };
    const hostHandle = host!.present(spec, () => {
      if (pending?.settle === settle) {
        pending = null;
      }
      settle('continue');
    });
    dismissCard = hostHandle;
    if (settled) hostHandle();
  });
}

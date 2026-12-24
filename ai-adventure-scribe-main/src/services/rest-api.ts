import type { Character } from '@/types/character';
import type { CombatParticipant, Condition } from '@/types/combat';

import { fetchWithAuth } from '@/infrastructure/api/rest-client';

export interface RestHitDie {
  id: string;
  characterId: string;
  className: string;
  dieType: string;
  totalDice: number;
  usedDice: number;
}

export interface RestorableResource {
  resourceType: string;
  resourceName: string;
  amountRestored: number | string;
  maxAmount?: number | string;
}

export interface RestApiResult {
  characterId: string;
  restType: 'short' | 'long';
  hpRestored: number;
  hitDiceSpent?: number;
  hitDiceRestored?: number;
  hitDiceRemaining: RestHitDie[];
  resourcesRestored: RestorableResource[];
  spellSlots: Record<string, { max?: number; current?: number }> | null;
  pactSlots: Character['pactSlots'] | null;
  classFeatures: Character['classFeatures'];
  restEventId: string;
}

function normalizeSpellSlots(
  spellSlots: RestApiResult['spellSlots'],
): Character['spellSlots'] | undefined {
  if (!spellSlots) return undefined;
  return Object.fromEntries(
    Object.entries(spellSlots).map(([level, slot]) => [
      Number(level),
      {
        max: slot.max ?? slot.current ?? 0,
        current: slot.current ?? slot.max ?? 0,
      },
    ]),
  ) as Character['spellSlots'];
}

/**
 * #264: fold the server's hit-dice rows into the sheet's { total, remaining, type } shape.
 * `type` is a display label: a single die type for single-class characters
 * ("d10"), or a per-class breakdown for multiclass ones ("2d10 + 2d6").
 * Rows are grouped in class-name order so the label is deterministic.
 */
export function aggregateHitDice(hitDice: RestHitDie[]): Character['hitDice'] | undefined {
  if (hitDice.length === 0) return undefined;
  const total = hitDice.reduce((sum, die) => sum + die.totalDice, 0);
  const used = hitDice.reduce((sum, die) => sum + die.usedDice, 0);
  const ordered = [...hitDice].sort((a, b) => a.className.localeCompare(b.className));
  const byType = new Map<string, number>();
  for (const die of ordered) {
    byType.set(die.dieType, (byType.get(die.dieType) ?? 0) + die.totalDice);
  }
  const parts = [...byType.entries()].map(([dieType, count]) => `${count}${dieType}`);
  return {
    total,
    remaining: Math.max(0, total - used),
    type: parts.length === 1 && ordered.length === 1 ? ordered[0].dieType : parts.join(' + '),
  };
}

/**
 * #2600: conditions a long rest ends. SRD 5.1 does not list condition-clearing
 * among long-rest benefits, so as a product decision a rest ends only the
 * conditions it resolves: unconscious ends when hit points are restored, and
 * prone is not carried through eight hours of rest. Lasting conditions
 * (poisoned, cursed, petrified, charmed, frightened, paralyzed, ...) survive
 * the rest.
 */
const LONG_REST_ENDED_CONDITIONS: ReadonlySet<string> = new Set(['unconscious', 'prone']);

export interface LongRestEntity {
  conditions?: Condition[] | null;
  activeConcentration?: unknown;
}

/**
 * #2600: the single long-rest semantics both rest appliers share. Returns the
 * conditions that survive the rest and ends concentration. Death-save tallies
 * are server-owned (#2618) and reset server-side in RestService.takeLongRest;
 * the client takes the wire value and never resets them itself. Exhaustion is
 * reduced server-side (RestService.takeLongRest calls
 * ExhaustionService.reduceExhaustion); the client does not re-derive it.
 * Combat-only action economy stays in the combat applier.
 */
export function applyLongRestSemantics(entity: LongRestEntity): {
  conditions: Condition[];
  activeConcentration: null;
} {
  const conditions = (entity.conditions ?? []).filter(
    (condition) => !LONG_REST_ENDED_CONDITIONS.has(condition.name.toLowerCase()),
  );
  return { conditions, activeConcentration: null };
}

export function applyRestResultToCharacter(character: Character, result: RestApiResult): Character {
  const spellSlots = normalizeSpellSlots(result.spellSlots);
  const hitDice = aggregateHitDice(result.hitDiceRemaining);

  return {
    ...character,
    ...(spellSlots ? { spellSlots } : {}),
    pactSlots: result.pactSlots ?? character.pactSlots,
    classFeatures: result.classFeatures ?? character.classFeatures,
    ...(hitDice ? { hitDice } : {}),
    hitPoints: character.hitPoints
      ? {
          ...character.hitPoints,
          current:
            result.restType === 'long'
              ? character.hitPoints.maximum
              : Math.min(
                  character.hitPoints.maximum,
                  character.hitPoints.current + result.hpRestored,
                ),
        }
      : character.hitPoints,
    // #2600: long-rest semantics (conditions, concentration) come from the
    // shared implementation — the sheet is not a second ruleset. Death-save
    // tallies are server-owned (#2618); the client never touches them.
    ...(result.restType === 'long' ? applyLongRestSemantics(character) : {}),
  };
}

export function applyRestResultToCombatParticipant(
  participant: CombatParticipant,
  result: RestApiResult,
): CombatParticipant {
  const hitDice = aggregateHitDice(result.hitDiceRemaining);
  const spellSlots = normalizeSpellSlots(result.spellSlots);

  return {
    ...participant,
    currentHitPoints:
      result.restType === 'long'
        ? participant.maxHitPoints
        : Math.min(participant.maxHitPoints, participant.currentHitPoints + result.hpRestored),
    ...(hitDice
      ? {
          hitDice: {
            max: hitDice.total,
            current: hitDice.remaining,
          },
        }
      : {}),
    ...(spellSlots ? { spellSlots: spellSlots as CombatParticipant['spellSlots'] } : {}),
    ...(result.restType === 'long'
      ? {
          // #2600: shared long-rest semantics; only combat action economy stays here.
          ...applyLongRestSemantics(participant),
          actionTaken: false,
          bonusActionTaken: false,
          reactionTaken: false,
          movementUsed: 0,
        }
      : {}),
  };
}

export class RestRefusedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'RestRefusedError';
  }
}

async function requestRest(
  characterId: string,
  restType: 'short' | 'long',
  hitDiceToSpend: number = 0,
  sessionId?: string,
): Promise<RestApiResult> {
  const response = await fetchWithAuth(
    `/v1/rest/characters/${encodeURIComponent(characterId)}/${restType}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(restType === 'short' ? { hitDiceToSpend } : {}),
        ...(sessionId ? { sessionId } : {}),
      }),
    },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    const reason = typeof body?.error === 'string' ? body.error.trim() : '';
    if (response.status >= 400 && response.status < 500 && reason) {
      throw new RestRefusedError(reason);
    }
    throw new Error(reason || 'Could not complete your rest. Please try again.');
  }
  return response.json() as Promise<RestApiResult>;
}

export const restApi = {
  shortRest: (characterId: string, hitDiceToSpend: number = 0) =>
    requestRest(characterId, 'short', hitDiceToSpend),
  /** `sessionId` names the game: then a fight left open in another game does not stop the rest. */
  longRest: (characterId: string, sessionId?: string) =>
    requestRest(characterId, 'long', 0, sessionId),
  attuneItem: async (characterId: string, itemId: string): Promise<void> => {
    const response = await fetchWithAuth(
      `/v1/characters/${encodeURIComponent(characterId)}/attune/${encodeURIComponent(itemId)}`,
      {
        method: 'POST',
      },
    );
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error || `Attunement failed with status ${response.status}`);
    }
  },
};

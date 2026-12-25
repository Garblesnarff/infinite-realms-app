/**
 * Agonizing Blast on Eldritch Blast (#2261, 2014 SRD 5.1): the Charisma modifier on EACH hit. The
 * rule is in shared/eldritch-invocations.ts. Read the bonus one time for the cast and add it to the
 * damage of every beam that hits, never to the dice of all the beams together (#2271).
 */
import { agonizingBlastBonus } from '../../../../shared/eldritch-invocations';
import { invocationsOf } from '../character/eldritch-invocations.js';

import type { DamagePart } from '../../../../shared/damage-parts';

export const agonizingBlastFor = async (
  characterId: string,
  charismaModifier: number,
): Promise<number> => agonizingBlastBonus(await invocationsOf(characterId), charismaModifier);

/**
 * One hit split into the blast and the bonus, so the engine line names the bonus. Resistance halves
 * the sum one time; the bonus's part is what the sum gains over the blast alone.
 */
export function agonizingBlastParts(
  hit: {
    damageBeforeResistances: number;
    effectiveResistance: boolean;
    effectiveVulnerability: boolean;
    effectiveImmunity: boolean;
    finalDamage: number;
    damageType: string;
  },
  bonus: number,
  hexDamage: number,
): { damageParts?: DamagePart[] } {
  if (bonus === 0 || hit.effectiveImmunity) return {};
  const blast = hit.damageBeforeResistances - bonus;
  const alone = hit.effectiveResistance
    ? Math.floor(blast / 2)
    : hit.effectiveVulnerability
      ? blast * 2
      : blast;
  const { damageType } = hit;
  return {
    damageParts: [
      { damageType, amount: alone },
      { damageType, amount: hit.finalDamage - alone, source: 'Agonizing Blast' },
      ...(hexDamage > 0 ? [{ damageType: 'necrotic', amount: hexDamage, source: 'Hex' }] : []),
    ],
  };
}

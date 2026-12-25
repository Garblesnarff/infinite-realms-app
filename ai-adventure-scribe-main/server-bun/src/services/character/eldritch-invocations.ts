import { and, eq } from 'drizzle-orm';

import { db } from '../../../../db/client';
import { characterLevelChoices } from '../../../../db/schema/index';
import { invocationById } from '../../../../shared/eldritch-invocations';
import { classLevelOfCharacter } from '../combat/combat-turn-flags.js';

/**
 * The hero's Warlock level and the invocations it picked (#2261). They are one row of
 * `character_level_choices`. No owner check: pass an id the server read.
 */
export async function invocationsOf(
  characterId: string,
): Promise<{ warlockLevel: number; held: string[] }> {
  const warlockLevel = await classLevelOfCharacter(characterId, 'Warlock');
  if (warlockLevel === 0) return { warlockLevel, held: [] };
  const [row] = await db
    .select({ choice: characterLevelChoices.choice })
    .from(characterLevelChoices)
    .where(
      and(
        eq(characterLevelChoices.characterId, characterId),
        eq(characterLevelChoices.className, 'Warlock'),
        eq(characterLevelChoices.kind, 'invocations'),
      ),
    )
    .limit(1);
  const options = (row?.choice as { options?: unknown } | null | undefined)?.options;
  const held = Array.isArray(options) ? options.filter((id) => invocationById(id)) : [];
  return { warlockLevel, held };
}

import { and, eq } from 'drizzle-orm';

import { subclassLevelOf } from './subclass-level.js';
import { db } from '../../../../db/client';
import { characterLevelChoices } from '../../../../db/schema/index';
import { huntersPreyOption, type HuntersPreyId } from '../../../../shared/hunters-prey';

/**
 * The hero's Ranger level as a Hunter (0 for everybody else) and the Hunter's Prey pick (#2261).
 * The pick is one row of `character_level_choices`. No owner check: pass an id the server read.
 */
export async function huntersPreyOf(
  characterId: string,
): Promise<{ hunterLevel: number; held: HuntersPreyId | null }> {
  const hunterLevel = await subclassLevelOf(characterId, 'Ranger', 'Hunter');
  if (hunterLevel === 0) return { hunterLevel, held: null };
  const [row] = await db
    .select({ choice: characterLevelChoices.choice })
    .from(characterLevelChoices)
    .where(
      and(
        eq(characterLevelChoices.characterId, characterId),
        eq(characterLevelChoices.className, 'Ranger'),
        eq(characterLevelChoices.kind, 'hunters-prey'),
      ),
    )
    .limit(1);
  const option = (row?.choice as { option?: unknown } | null | undefined)?.option;
  return { hunterLevel, held: huntersPreyOption(option)?.id ?? null };
}

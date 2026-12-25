import { and, eq, sql } from 'drizzle-orm';

import { db } from '../../../../db/client';
import { characters, characterSubclasses } from '../../../../db/schema/index';
import { subclassFromClassFeatureChoices } from '../../../../shared/class-feature-choices';
import { AVAILABLE_SUBCLASSES } from '../../types/class-features.js';
import { classLevelOf } from '../progression/limited-feature-uses.js';

/**
 * The hero's level in `className` when the hero holds `subclassName`, else 0 (#2261).
 *
 * A premade and a level-up record the subclass in `character_subclasses`. An older wizard-made hero
 * holds it only as a choice string in `characters.class_features`. The recorded row wins.
 */
export async function subclassLevelOf(
  characterId: string,
  className: string,
  subclassName: string,
): Promise<number> {
  const [row] = await db
    .select({
      class: characters.class,
      level: characters.level,
      classLevels: characters.classLevels,
      classFeatures: characters.classFeatures,
      recorded: characterSubclasses.subclassName,
    })
    .from(characters)
    .leftJoin(
      characterSubclasses,
      and(
        eq(characterSubclasses.characterId, characters.id),
        eq(sql`lower(${characterSubclasses.className})`, className.toLowerCase()),
      ),
    )
    .where(eq(characters.id, characterId))
    .limit(1);
  if (!row) return 0;
  const held =
    row.recorded ??
    subclassFromClassFeatureChoices(row.classFeatures, AVAILABLE_SUBCLASSES[className] ?? []);
  return held === subclassName ? classLevelOf(row, className) : 0;
}

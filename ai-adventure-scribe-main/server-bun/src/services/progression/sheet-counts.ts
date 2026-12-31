/**
 * #2261: the counts the character sheet shows, by the same rules that spend them. A read only.
 * A counted feature the hero holds no row for has no count: the server cannot spend it either.
 * The two paladin pools are full without a row, as a first spend finds them.
 */
import { and, eq } from 'drizzle-orm';

import { countedFamilyPool, limitedFeatureContext } from './limited-feature-uses.js';
import { db } from '../../../../db/client';
import { characterFeatures, classFeaturesLibrary } from '../../../../db/schema/index';

export type SheetCounts = Record<string, { currentUses: number; maxUses: number }>;

/** Sheet key, the class that owns the row, and the family it is counted in. */
const FAMILIES: Array<[key: string, className: string, family: string]> = [
  ['rage', 'Barbarian', 'barbarian-rage'],
  ['bardic_inspiration', 'Bard', 'bard-bardic-inspiration'],
  ['channel_divinity', 'Cleric', 'cleric-channel-divinity'],
  ['channel_divinity', 'Paladin', 'paladin-channel-divinity'],
  ['wild_shape', 'Druid', 'druid-wild-shape'],
  ['second_wind', 'Fighter', 'fighter-second-wind'],
  ['action_surge', 'Fighter', 'fighter-action-surge'],
  ['ki', 'Monk', 'monk-ki'],
  ['sorcery_points', 'Sorcerer', 'sorcerer-sorcery-points'],
];

export async function sheetCounts(characterId: string, userId: string): Promise<SheetCounts> {
  const counts: SheetCounts = {};
  for (const [key, className, family] of FAMILIES) {
    const pool = await countedFamilyPool({ characterId, userId, className, family });
    if (pool) counts[key] = { currentUses: pool.remaining, maxUses: pool.max };
  }

  const paladin = await limitedFeatureContext(characterId, userId, 'Paladin');
  if (!paladin || paladin.classLevel < 1) return counts;
  const rows = await db
    .select({
      featureName: classFeaturesLibrary.featureName,
      usesRemaining: characterFeatures.usesRemaining,
    })
    .from(characterFeatures)
    .innerJoin(classFeaturesLibrary, eq(characterFeatures.featureId, classFeaturesLibrary.id))
    .where(
      and(
        eq(characterFeatures.characterId, characterId),
        eq(classFeaturesLibrary.className, 'Paladin'),
      ),
    );
  const pooled: Array<[string, string, number]> = [
    ['lay_on_hands', 'Lay on Hands', paladin.classLevel * 5],
    ['divine_sense', 'Divine Sense', Math.max(1, 1 + (paladin.abilityModifiers?.charisma ?? 0))],
  ];
  for (const [key, featureName, max] of pooled) {
    const row = rows.find((candidate) => candidate.featureName === featureName);
    counts[key] = { currentUses: row?.usesRemaining ?? max, maxUses: max };
  }
  return counts;
}

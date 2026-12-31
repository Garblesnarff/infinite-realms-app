/**
 * The Legend gates of a hero (#1239): make your own (#1344), take one into another adventure, or
 * change who a premade is (#2314). The plan comes from the strict lookup: a fault is a 503, never
 * a silent Free.
 */
import { isDeepStrictEqual } from 'node:util';

import { logger } from './logger.js';
import { resolveUserPlanStrict } from './user-plan.js';
import { isAnotherAdventure, type HeroAdventures } from '../../../shared/hero-adventure-rule.js';
import { planHasPaidFeatures } from '../../../shared/plan-features';

import type { Character, CharacterStats } from '../../../db/schema/index';

export interface LegendRefusal {
  status: 403 | 503;
  body: { error: string; code: 'LEGEND_REQUIRED' | 'PLAN_UNAVAILABLE' };
}

const PLAN_UNAVAILABLE: LegendRefusal = {
  status: 503,
  body: { error: 'Plan unavailable. Try again.', code: 'PLAN_UNAVAILABLE' },
};

/** Null for a paid plan. `message` tells a Free player what the Legend plan would allow. */
export async function legendPlanRefusal(
  userId: string,
  message: string,
): Promise<LegendRefusal | null> {
  let plan: string;
  try {
    plan = await resolveUserPlanStrict(userId);
  } catch (error) {
    logger.error({ msg: 'LEGEND_GATE plan lookup failed', error });
    return PLAN_UNAVAILABLE;
  }
  if (planHasPaidFeatures(plan)) return null;
  return { status: 403, body: { error: message, code: 'LEGEND_REQUIRED' } };
}

/**
 * A new session of a hero in this campaign. His own campaign, and every campaign where he already
 * has a session, stay free and need no plan lookup. `readHero` gives null for a hero who is not this
 * person's: the create answers 404.
 */
export async function otherAdventureRefusal(
  userId: string,
  campaignId: string,
  readHero: () => Promise<HeroAdventures | null>,
): Promise<LegendRefusal | null> {
  let hero: HeroAdventures | null;
  try {
    hero = await readHero();
  } catch (error) {
    logger.error({ msg: 'LEGEND_GATE hero lookup failed', error });
    return PLAN_UNAVAILABLE;
  }
  if (!hero || !isAnotherAdventure(hero, campaignId)) return null;
  return legendPlanRefusal(userId, 'Taking a hero into another adventure is a Legend feature');
}

const same = (sent: unknown, stored: unknown): boolean =>
  sent === undefined || isDeepStrictEqual(sent ?? null, stored ?? null);

/** Who a premade is. What he has, knows and looks like is not here: that changes in play. */
export interface HeroIdentity {
  name?: string;
  race?: string | null;
  class?: string | null;
  level?: number;
  classLevels?: unknown;
  totalLevel?: number;
}

type AbilityScores = Partial<
  Pick<
    CharacterStats,
    'strength' | 'dexterity' | 'constitution' | 'intelligence' | 'wisdom' | 'charisma'
  >
>;

/** A save that sends the stored values back is no change. Levels and scores that a hero earns are written by the level-up routes. */
export async function premadeIdentityRefusal(
  userId: string,
  hero: Character & { stats?: CharacterStats | null },
  sent: HeroIdentity,
  scores: AbilityScores = {},
): Promise<LegendRefusal | null> {
  if (hero.origin !== 'starter') return null;
  const unchanged =
    same(sent.name, hero.name) &&
    same(sent.race, hero.race) &&
    same(sent.class, hero.class) &&
    same(sent.level, hero.level) &&
    same(sent.classLevels, hero.classLevels) &&
    same(sent.totalLevel, hero.totalLevel) &&
    same(scores.strength, hero.stats?.strength) &&
    same(scores.dexterity, hero.stats?.dexterity) &&
    same(scores.constitution, hero.stats?.constitution) &&
    same(scores.intelligence, hero.stats?.intelligence) &&
    same(scores.wisdom, hero.stats?.wisdom) &&
    same(scores.charisma, hero.stats?.charisma);
  if (unchanged) return null;
  return legendPlanRefusal(userId, 'Changing who a premade hero is, is a Legend feature');
}

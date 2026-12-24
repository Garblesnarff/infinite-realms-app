import {
  boardDistanceShadowPatterns,
  engineWordShadowPatterns,
} from '../../../../shared/narration-board-shadow.js';
import { logger } from '../../lib/logger.js';

import type { TacticalMap } from '../../tactical/types.js';

const nonEmptyList = (value: unknown): boolean => Array.isArray(value) && value.length > 0;

/** What the board denies in this prose: the hero's distance to each living creature, by name. */
async function deniedByBoard(text: string, map: TacticalMap): Promise<string[]> {
  const { getDistance } = await import('../../tactical/engine.js');
  // One player, one hero: the board seats a single `pc`.
  const hero = map.entities.find((entity) => entity.type === 'pc');
  if (!hero) return [];
  const creatures = map.entities
    .filter((entity) => entity.type === 'monster' && entity.isLiving !== false)
    .map((entity) => {
      const names = [entity.name, entity.displayName].filter((name): name is string => !!name);
      return {
        // "Goblin 2" is "the goblin" in prose.
        names: [...new Set(names.flatMap((name) => [name, name.replace(/\s+\d+$/, '')]))],
        distanceFeet: getDistance(hero, entity),
      };
    });
  const allies = map.entities
    .filter((entity) => (entity.type === 'pc' || entity.type === 'npc') && entity !== hero)
    .flatMap((entity) => (entity.name ? [entity.name] : []));
  return boardDistanceShadowPatterns(text, creatures, allies);
}

/**
 * #2236 (SHADOW): counts fight replies whose prose states a distance that the board denies, or uses
 * the word "engine". The board is read now, after the last resolved action, and not from the
 * request, whose text can be older. Every checked reply writes one line, so a count has a
 * denominator. `declares` marks a reply that still asks for an action or a roll: the player reads
 * the telling that follows it, not its prose. Names only, never the text. Never fails the turn.
 */
export async function logFightProseShadow({
  envelope,
  sessionId,
  userId,
  model,
}: {
  envelope: Record<string, unknown> | null;
  sessionId: string;
  userId: string;
  model?: string;
}): Promise<void> {
  if (!envelope || typeof envelope.text !== 'string' || !envelope.text.trim()) return;
  try {
    const { CombatEncounterService } = await import('../combat/combat-encounter-service.js');
    // Owner-scoped: the board below is read only for this user's own fight.
    const encounter = await CombatEncounterService.getActiveEncounter(sessionId, userId);
    if (!encounter) return;
    const { loadActiveTacticalMap } = await import('../combat/tactical-map-store.js');
    const map = await loadActiveTacticalMap(sessionId);
    const patterns = [
      ...(map ? await deniedByBoard(envelope.text, map) : []),
      ...engineWordShadowPatterns(envelope.text),
    ];
    logger.info({
      msg: 'DM_FIGHT_PROSE_CHECKED',
      sessionId,
      matched: patterns.length > 0,
      patterns,
      // The version of the board that the prose was compared with.
      round: encounter.currentRound,
      turn: encounter.currentTurnOrder,
      declares: nonEmptyList(envelope.combat_actions) || nonEmptyList(envelope.roll_requests),
      ...(model ? { model } : {}),
    });
  } catch (error) {
    logger.warn({ msg: 'DM_FIGHT_PROSE_CHECK_FAILED', sessionId, error });
  }
}

/**
 * #130: the live character sheet's invalidation signal for story appliers.
 *
 * Story damage, items, XP, rests, conditions, spell-slot spends and feature
 * spends are written server-side, out of combat, where no
 * `combat_state_updated` publish follows. The live sheet (CharacterContext)
 * only refreshes on the `combat-state-updated` window event (#2641), so
 * without this the sheet keeps the stale value until a hard reload — the
 * server had saved the new HP/XP/inventory, but nothing told the client.
 *
 * Each story applier calls `publishStoryCharacterUpdate` after its write, and
 * the session socket forwards `character_state_updated` as the
 * `character-state-updated` window event, which the character refresh hook
 * listens for. `broadcastToRoom` defers past an ambient DB transaction, so a
 * client's refetch always lands after the write commits.
 */
import { broadcastToRoom } from '../collaboration/room-manager.js';

export type StoryCharacterUpdateReason =
  | 'story_damage'
  | 'story_items'
  | 'story_xp'
  | 'story_rest'
  | 'story_healing'
  | 'story_conditions'
  | 'story_slots'
  | 'story_features'
  | 'story_inspiration'
  | 'story_death_save'
  | 'combat_ended';

/** The socket message type the client maps to the `character-state-updated` window event. */
export const STORY_CHARACTER_UPDATED_MESSAGE = 'character_state_updated';

export function publishStoryCharacterUpdate(
  sessionId: string,
  reason: StoryCharacterUpdateReason,
  extra?: { currentHp?: number; maxHp?: number },
): void {
  broadcastToRoom(sessionId, null as never, {
    type: STORY_CHARACTER_UPDATED_MESSAGE,
    reason,
    ...extra,
    timestamp: Date.now(),
  });
}

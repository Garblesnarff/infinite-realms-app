import { isPlainMove, readSlotAtEnd } from './declared-heal.js';
import { resolveDigestEntity } from './digest-parse.js';

import type { DigestEntity, TacticalDigest } from './digest-parse.js';

export interface SplitTargets {
  /** Enemies on the board, in the player's order. Empty: a name is not one of them, so ask. */
  targetIds: string[];
  slotLevel: number | null;
}

/**
 * The enemies that a typed beam or dart spell is split between (#2271): "Magic Missile at the goblin
 * and the wolf with a 2nd-level slot". Null when the words name one target or none, which the older
 * reader handles. A second name that is not an enemy on the board makes the caller ask: the darts
 * must not all go to the first one without a word.
 */
export function readSplitTargets(
  playerInput: string,
  spellName: string,
  digest: TacticalDigest,
  actor: DigestEntity,
): SplitTargets | null {
  const from = playerInput.toLowerCase().indexOf(spellName.toLowerCase());
  if (from < 0) return null;
  const phrase = /^ (?:at|on|against) (?:both )?([^.!?;\n]+)/i.exec(
    playerInput.slice(from + spellName.length),
  )?.[1];
  if (!phrase) return null;
  const { rest, slotLevel } = readSlotAtEnd(phrase.trim());
  // Every second part is what joins the names.
  const parts = rest.split(/(\s*,\s*(?:and\s+)?|\s+and\s+)/i);
  const targetIds: string[] = [];
  let names = 0;
  let unknown = false;
  for (let index = 0; index < parts.length; index += 2) {
    const part = parts[index].trim();
    const name = part.replace(/^(?:at |on )?(?:the )?/i, '');
    const entity = resolveDigestEntity(digest, name);
    if (entity && actor.relations.has(entity.id) && !targetIds.includes(entity.id)) {
      targetIds.push(entity.id);
      names += 1;
    } else if (
      index === 0 ||
      entity ||
      /^(?:at |on )?(?:the|an?|that|this|those|my) /i.test(part) ||
      (/and/i.test(parts[index - 1]) &&
        name.split(/\s+/).length <= 2 &&
        !/^i\b/i.test(part) &&
        !isPlainMove(part))
    ) {
      // A name, but not of an enemy that stands here. Other words ("aiming low") are no name.
      unknown = true;
      names += 1;
    }
  }
  if (names < 2) return null;
  return { targetIds: unknown ? [] : targetIds, slotLevel };
}

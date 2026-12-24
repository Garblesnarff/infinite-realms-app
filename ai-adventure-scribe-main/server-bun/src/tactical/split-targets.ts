import { resolveDigestEntity } from './digest-parse.js';

import type { DigestEntity, TacticalDigest } from './digest-parse.js';

/**
 * The enemies that a typed beam or dart spell is split between (#2271): "Magic Missile at the
 * goblin and the wolf". Null unless the words after the spell's name are only names of two or more
 * enemies on the board, so "at the goblin and I run" and "two at the goblin, one at the wolf" are
 * not read as one.
 */
export function readSplitTargets(
  playerInput: string,
  spellName: string,
  digest: TacticalDigest,
  actor: DigestEntity,
): string[] | null {
  const from = playerInput.toLowerCase().indexOf(spellName.toLowerCase());
  if (from < 0) return null;
  const phrase = /^ (?:at|on|against) (?:both )?([^.!?;\n]{1,200})[.!]*\s*$/i.exec(
    playerInput.slice(from + spellName.length),
  )?.[1];
  if (!phrase) return null;
  const ids: string[] = [];
  for (const name of phrase.split(/\s*,\s*(?:and\s+)?|\s+and\s+/i)) {
    const entity = resolveDigestEntity(digest, name.replace(/^(?:the|at|on) (?:the )?/i, ''));
    if (!entity || !actor.relations.has(entity.id) || ids.includes(entity.id)) return null;
    ids.push(entity.id);
  }
  return ids.length > 1 ? ids : null;
}

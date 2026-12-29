import type { EngineResultCard } from '@/services/combat/engine-result-card';
import type { ChatMessage } from '@/types/game';

import { combatEngineBlocksFromContext } from '@/utils/combat-engine-blocks';

const HITS = new Set(['HIT', 'CRITICAL HIT', 'AUTO-HIT']);

/** What one foe did, in a few words. Empty when no card says it. */
function deed(cards: readonly EngineResultCard[]): string {
  const attacks = cards.filter((card) => card.kind === 'attack' && card.badge?.word !== 'REFUSED');
  if (attacks.length > 0) {
    const hits = attacks.filter((card) => HITS.has(card.badge?.word ?? '')).length;
    if (hits === 0) return 'misses';
    const lost = attacks.reduce((sum, card) => sum + (card.hp?.lost ?? 0), 0);
    const share = attacks.length > 1 ? ` ${hits} of ${attacks.length} times` : '';
    return `hits${share}${lost > 0 ? ` for ${lost}` : ''}`;
  }
  if (cards.some((card) => card.kind === 'spell')) return 'casts a spell';
  return cards.some((card) => card.kind === 'move') ? 'moves' : '';
}

/**
 * One line for the foes' turns that end the story, when two or more foes acted since the player did
 * (#2402). On a phone the story box is lower than one result card in a fight, so only the last blow
 * was in view. Null when anything else, such as the DM's reply, stands after the foes' turns.
 */
export function foesRoundLine(messages: readonly ChatMessage[]): string | null {
  const cardsOf = new Map<string, EngineResultCard[]>();
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at];
    const blocks =
      message.sender === 'system' ? combatEngineBlocksFromContext(message.context) : [];
    if (blocks.length === 0 || blocks.some((block) => block.source !== 'npc')) break;
    for (const { actor, cards } of [...blocks].reverse()) {
      const foesCards = (cards ?? []).filter((card) => card.side === 'enemy');
      if (actor && foesCards.length > 0) {
        cardsOf.set(actor, [...foesCards, ...(cardsOf.get(actor) ?? [])]);
      }
    }
  }
  const deeds = [...cardsOf]
    .reverse()
    .map(([actor, cards]) => [actor, deed(cards)] as const)
    .filter(([, words]) => words !== '');
  if (deeds.length < 2) return null;
  return `Foes: ${deeds.map(([actor, words]) => `${actor} ${words}`).join('. ')}.`;
}

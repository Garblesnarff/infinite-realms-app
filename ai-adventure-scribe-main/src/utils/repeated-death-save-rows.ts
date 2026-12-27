import type { ChatMessage } from '@/types/game';

/**
 * The rows that a reload repeated while a death save waited for its die (#2402). The line "Death
 * saving throw." is saved when the save opens, and a page that loads again opens the same save with
 * a second line; the broken-off turn can leave an error line between them. A save that was made has
 * the engine's own line after it, so it is never taken for a repeated one.
 */
export function repeatedDeathSaveRows(messages: readonly ChatMessage[]): Set<ChatMessage> {
  const repeated = new Set<ChatMessage>();
  /** The last save that opened, and the error lines after it. */
  let waiting: ChatMessage[] = [];
  for (const message of messages) {
    const intent = message.context?.intent;
    if (message.sender === 'player' && intent === 'death_save_turn') {
      waiting.forEach((row) => repeated.add(row));
      waiting = [message];
    } else if (waiting.length > 0 && intent === 'error_recovery') waiting.push(message);
    else waiting = [];
  }
  return repeated;
}

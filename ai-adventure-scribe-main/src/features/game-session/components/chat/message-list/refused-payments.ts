import { isEngineLine, isRefusedPaymentLine } from './engine-line-model';

import type { ChatMessage } from '@/types/game';

/**
 * #2136: the server refuses a payment after the DM wrote the reply, so the refusal is saved below
 * prose that can hand the item over. It belongs above that prose. This gives, for each DM reply,
 * the refusals to show at its head. Display only: the rows, and the DM request, keep their order.
 * The live row can also arrive before the reply; then it goes with the next reply of the turn. A
 * refusal in a turn with no reply is not in the map and stays where it is.
 */
export function refusedPaymentsByReply(
  messages: readonly ChatMessage[],
): Map<ChatMessage, ChatMessage[]> {
  const byReply = new Map<ChatMessage, ChatMessage[]>();
  let reply: ChatMessage | null = null;
  let early: ChatMessage[] = [];
  for (const message of messages) {
    if (message.sender === 'player') {
      reply = null;
      early = [];
    } else if (message.sender === 'dm' && !isEngineLine(message.text)) {
      reply = message;
      if (early.length > 0) byReply.set(message, early);
      early = [];
    } else if (message.sender === 'system' && isRefusedPaymentLine(message.text)) {
      if (reply) byReply.set(reply, [...(byReply.get(reply) ?? []), message]);
      else early = [...early, message];
    }
  }
  return byReply;
}

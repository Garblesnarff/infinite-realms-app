/**
 * #2136 item 2: a coin line in the reply's `items` moves the hero's purse
 * (`characters.gold_pieces`), not an inventory row. Before, a narrated payment was logged as
 * applied and took nothing, and found gold became an item beside the purse.
 *
 * Only gold: silver and copper lines stay ordinary items.
 */
import { logger } from '../../lib/logger.js';
import { engineChatLineExists, postEngineChatLine } from '../engine-chat-line.js';

import type { StoryItemChange } from './story-items.js';
import type { EngineChatLineWriter } from '../engine-chat-line.js';

/** The `item_name` of a purse movement in `story_item_events`. No item has this name. */
export const GOLD_MOVED = 'gold_pieces';
/** The same for a payment larger than the purse. `quantity` holds the price; nothing moved. */
export const GOLD_REFUSED = 'gold_pieces_refused';
/** The same for a gain that was cut to the cap. `quantity` holds the gold that moved. */
export const GOLD_CAPPED = 'gold_pieces_capped';
export const GOLD_EVENTS = [GOLD_MOVED, GOLD_REFUSED, GOLD_CAPPED];

/** `characters.gold_pieces` is a Postgres integer. */
export const MAX_GOLD = 2_147_483_647;

/**
 * The most gold one reply can give (#2136). The DM is a model, and a player can talk it into a
 * fortune. The largest quest reward in the finished campaigns is 10,000 gp.
 */
export const MAX_GOLD_GAIN = 10_000;

/** "gold", "gp", "Gold Pieces", "gold coins", with an amount or not: "10 gp", "1,000 gold". */
const COIN_NAME = /^(?:(\d[\d,]*)\s*)?(?:gp|gold(?:[\s_]+(?:pieces?|coins?))?(?:\s*\(gp\))?)$/i;

/**
 * The gold a line moves, or null for a line that is not coins ("gold ring", "pouch with 15 gp").
 * An amount in the name counts `quantity` times, as creation reads it, except that
 * `10 gp` x10 is the same ten coins written twice.
 */
export function goldAmount(item: Pick<StoryItemChange, 'name' | 'quantity'>): number | null {
  const match = COIN_NAME.exec(item.name.trim());
  if (!match) return null;
  if (match[1] === undefined) return item.quantity;
  const named = Number(match[1].replace(/,/g, ''));
  return named === item.quantity ? named : named * item.quantity;
}

export interface GoldMovement {
  gain: number;
  lose: number;
}

/** Splits a reply's lines into the purse movement and the items. */
export function splitGold(items: StoryItemChange[]): {
  gold: GoldMovement;
  rest: StoryItemChange[];
} {
  const gold: GoldMovement = { gain: 0, lose: 0 };
  const rest: StoryItemChange[] = [];
  for (const item of items) {
    const amount = goldAmount(item);
    if (amount === null) rest.push(item);
    else gold[item.change] = Math.min(MAX_GOLD, gold[item.change] + amount);
  }
  return { gold, rest };
}

/**
 * Posts one engine line for each purse change of this player message. It reads the stored
 * events, so a Retry posts a line that was lost and never a second one. Never throws.
 */
export async function ensureGoldNotices(
  input: {
    sessionId: string;
    userId: string;
    characterId: string;
    playerMessageAt: Date;
    /** The reply that moves the gold. Its lines stand with it, also when it is saved late (#2234). */
    storyReplyId?: string;
    /** The purse after this message, from the row the writer held locked. */
    purse: number;
  },
  writer: EngineChatLineWriter = postEngineChatLine,
): Promise<void> {
  const { sessionId, userId, characterId, playerMessageAt, storyReplyId, purse } = input;
  try {
    const { db } = await import('../../../../db/client');
    const { and, eq, inArray } = await import('drizzle-orm');
    const { storyItemEvents } = await import('../../../../db/schema/index');
    const events = await db
      .select({
        itemName: storyItemEvents.itemName,
        change: storyItemEvents.change,
        quantity: storyItemEvents.quantity,
      })
      .from(storyItemEvents)
      .where(
        and(
          eq(storyItemEvents.characterId, characterId),
          eq(storyItemEvents.sessionId, sessionId),
          eq(storyItemEvents.playerMessageAt, playerMessageAt),
          inArray(storyItemEvents.itemName, GOLD_EVENTS),
        ),
      );
    if (events.length === 0) return;
    const gp = (amount: number): string => `${amount.toLocaleString('en-US')} gp`;
    const gained = events.find((event) => event.change === 'gain');
    const paid = events.find((event) => event.change === 'lose' && event.itemName === GOLD_MOVED);
    const refused = events.find((event) => event.itemName === GOLD_REFUSED);
    const lines: Array<{ kind: string; text: string }> = [];
    // The gain is applied first, so its total is the purse before the payment left.
    if (gained)
      lines.push({
        kind: 'gain',
        text:
          `+${gp(gained.quantity)}` +
          (gained.itemName === GOLD_CAPPED ? ' (the most one reply can give)' : '') +
          `. You have ${gp(purse + (paid?.quantity ?? 0))}.`,
      });
    if (paid) lines.push({ kind: 'lose', text: `−${gp(paid.quantity)}. ${gp(purse)} left.` });
    if (refused)
      lines.push({
        kind: 'lose',
        text: `Not enough gold: ${gp(refused.quantity)} needed, you have ${gp(purse)}. No gold was paid and no item changed hands.`,
      });
    for (const line of lines) {
      const idSeed = `story-gold:${sessionId}:${characterId}:${playerMessageAt.getTime()}:${line.kind}`;
      if (await engineChatLineExists(idSeed)) continue;
      await writer({
        sessionId,
        userId,
        idSeed,
        text: `⚙️ Engine: Gold — ${line.text}`,
        context: { intent: 'story_gold', ...(storyReplyId ? { storyReplyId } : {}) },
      });
    }
  } catch (error) {
    logger.warn({
      msg: 'STORY_GOLD_NOTICE_FAILED_WILL_RETRY',
      sessionId,
      characterId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

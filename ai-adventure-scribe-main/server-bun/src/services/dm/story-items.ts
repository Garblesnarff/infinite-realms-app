/**
 * #218 step 3: items the story grants or takes (`items` in the reply) reach the inventory.
 * The server is the one writer: it inserts or removes `inventory_items` rows, which the
 * sheet reads on its next load. Same once-per-player-message key as the slot spend and
 * the XP award: Retry re-sends the same saved message, so a second movement for it must
 * not land again.
 *
 * Idempotency lives in `story_item_events`, one marker row per applied movement keyed on
 * the persisted DM reply row and item name, in the style of `experience_events`. Legacy
 * callers still carry the player-message timestamp as a compatibility fallback.
 * The inventory rows themselves cannot serve as the marker: a loss deletes its rows, so a
 * retry would find nothing and remove again. The character row is locked first, so two
 * turns for one message cannot both read "nothing applied yet" and both write.
 */

import { ownedSessionCharacter } from './dm-feature-gate.js';
import {
  ensureGoldNotices,
  GOLD_CAPPED,
  GOLD_EVENTS,
  GOLD_MOVED,
  GOLD_REFUSED,
  goldAmount,
  MAX_GOLD,
  MAX_GOLD_GAIN,
  splitGold,
} from './story-gold.js';
import { playerMessage } from './story-spell-slots.js';
import { resolveCatalogItem } from '../../data/itemCatalog.js';
import { logger } from '../../lib/logger.js';

export type StoryItemChange = {
  name: string;
  quantity: number;
  change: 'gain' | 'lose';
};

export type StoryItemsOutcome =
  | 'applied'
  | 'already_applied'
  | 'invalid_items'
  | 'no_character'
  | 'no_player_message'
  | 'roll_pending';

/** A turn that moves more than this many item lines is a prompt bug, not loot. */
const MAX_ITEMS_PER_TURN = 10;

function validItems(items: unknown): items is StoryItemChange[] {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS_PER_TURN)
    return false;
  return items.every((item) => {
    if (!item || typeof item !== 'object') return false;
    const c = item as StoryItemChange;
    if (typeof c.name !== 'string' || c.name.trim().length === 0 || c.name.trim().length > 120)
      return false;
    if (!Number.isInteger(c.quantity) || c.quantity < 1) return false;
    // #2136: 99 is the limit for things. A 100 gp reward is coins, and is one line.
    const gold = goldAmount(c);
    if (gold === null ? c.quantity > 99 : gold < 1 || !Number.isSafeInteger(gold)) return false;
    return c.change === 'gain' || c.change === 'lose';
  });
}

export async function applyStoryItemsOnce(input: {
  characterId: string;
  /** Names the owner on the purse write. The caller has already checked ownership. */
  userId?: string;
  sessionId: string;
  /** The persisted DM reply row; legacy direct callers may omit it. */
  dialogueId?: string;
  /** The player message's created_at (the server clock), retained for legacy markers. */
  playerMessageAt: Date;
  items: StoryItemChange[];
  /** Told the purse as the locked row holds it when this call is done. */
  onPurse?: (purse: number) => void;
}): Promise<'applied' | 'already_applied'> {
  const { db } = await import('../../../../db/client');
  const { and, eq, inArray, or, sql } = await import('drizzle-orm');
  const { characters, inventoryItems, storyItemEvents, characterEquipment } =
    await import('../../../../db/schema/index');
  const { characterId, userId, sessionId, dialogueId, playerMessageAt } = input;
  const { gold, rest: items } = splitGold(input.items);
  const outcome = await db.transaction(async (tx) => {
    // Lock the character row: two turns for one message cannot both read
    // "nothing applied yet" and both move the items.
    const [locked] = await tx
      .select({ id: characters.id, gold: characters.goldPieces })
      .from(characters)
      .where(eq(characters.id, characterId))
      .for('update');
    if (!locked) return 'already_applied';
    let anyApplied = false;
    // The reply key covers late reconciliation; the turn key also preserves Retry
    // and pre-deploy markers whose dialogue_id is NULL.
    const thisTurn = and(
      eq(storyItemEvents.characterId, characterId),
      eq(storyItemEvents.sessionId, sessionId),
      dialogueId
        ? or(
            eq(storyItemEvents.dialogueId, dialogueId),
            eq(storyItemEvents.playerMessageAt, playerMessageAt),
          )
        : eq(storyItemEvents.playerMessageAt, playerMessageAt),
    );
    const { claimStoryEffect } = await import('../story-effect-claim.js');
    const claimEvent = (name: string, change: 'gain' | 'lose', quantity: number, seed = name) =>
      claimStoryEffect(
        JSON.stringify([
          'story-item',
          sessionId,
          characterId,
          playerMessageAt.getTime(),
          seed.toLowerCase(),
          change,
        ]),
        (id) =>
          tx
            .insert(storyItemEvents)
            .values({
              id,
              characterId,
              sessionId,
              ...(dialogueId ? { dialogueId } : {}),
              playerMessageAt,
              itemName: name,
              change,
              quantity,
            })
            .onConflictDoNothing({ target: storyItemEvents.id })
            .returning({ id: storyItemEvents.id }),
      );
    // #2136: coins move the purse. The gain goes first, so a sale can pay for a purchase in the
    // same reply. A payment larger than the purse moves nothing, and stays refused on Retry.
    let purse = locked.gold ?? 0;
    for (const change of ['gain', 'lose'] as const) {
      const capped = change === 'gain' && gold.gain > MAX_GOLD_GAIN;
      const amount = capped ? MAX_GOLD_GAIN : gold[change];
      if (amount === 0) continue;
      const [marked] = await tx
        .select({ id: storyItemEvents.id })
        .from(storyItemEvents)
        .where(
          and(
            thisTurn,
            inArray(storyItemEvents.itemName, GOLD_EVENTS),
            eq(storyItemEvents.change, change),
          ),
        )
        .limit(1);
      if (marked) continue;
      const refused = change === 'lose' && amount > purse;
      const event = refused ? GOLD_REFUSED : capped ? GOLD_CAPPED : GOLD_MOVED;
      if (!(await claimEvent(event, change, amount, GOLD_MOVED))) continue;
      anyApplied = true;
      if (refused) continue;
      purse = change === 'gain' ? Math.min(MAX_GOLD, purse + amount) : purse - amount;
      await tx
        .update(characters)
        .set({ goldPieces: purse, updatedAt: new Date() })
        .where(
          and(
            eq(characters.id, characterId),
            userId ? or(eq(characters.userId, userId), eq(characters.ownerId, userId)) : undefined,
          ),
        );
    }
    input.onPurse?.(purse);
    // FIX round 3: two gain lines for the same item in one reply must both count.
    // Sum duplicate (name, change) lines before applying, so one idempotency
    // marker covers the total instead of the second line being skipped as a retry.
    const grouped = new Map<string, { name: string; quantity: number; change: 'gain' | 'lose' }>();
    for (const item of items) {
      const name = item.name.trim();
      const key = `${name.toLowerCase()}|${item.change}`;
      const existing = grouped.get(key);
      // The validation caps each line at 99; cap the summed total the same way.
      if (existing) existing.quantity = Math.min(99, existing.quantity + item.quantity);
      else grouped.set(key, { name, quantity: item.quantity, change: item.change });
    }
    // #2136: a deal the hero cannot pay for does not happen. Without this the payment was refused
    // and the rope still landed, free. It reads the marker, so a Retry with a fuller purse holds.
    if (gold.lose > 0) {
      const [unpaid] = await tx
        .select({ id: storyItemEvents.id })
        .from(storyItemEvents)
        .where(and(thisTurn, eq(storyItemEvents.itemName, GOLD_REFUSED)))
        .limit(1);
      if (unpaid) grouped.clear();
    }
    for (const item of grouped.values()) {
      // FIX round 3: resolve the name against the item catalog first, so a found
      // "Longsword" lands with the right type and stats. Uncatalogued names fall
      // back to a free-text "equipment" row, as before.
      const catalog = item.change === 'gain' ? resolveCatalogItem(item.name) : null;
      const canonicalName = catalog?.name ?? item.name;
      const [marked] = await tx
        .select({ id: storyItemEvents.id })
        .from(storyItemEvents)
        .where(
          and(
            thisTurn,
            eq(sql`lower(${storyItemEvents.itemName})`, canonicalName.toLowerCase()),
            eq(storyItemEvents.change, item.change),
          ),
        )
        .limit(1);
      if (marked) continue;
      const claim = await claimEvent(canonicalName, item.change, item.quantity);
      if (!claim) continue;
      if (item.change === 'gain') {
        // FIX round 3: a row with the same item already on the character absorbs
        // the find — three finds of Torch are one row of quantity 3, not three rows.
        const [existing] = await tx
          .select({ id: inventoryItems.id, quantity: inventoryItems.quantity })
          .from(inventoryItems)
          .where(
            and(
              eq(inventoryItems.characterId, characterId),
              eq(sql`lower(${inventoryItems.name})`, canonicalName.toLowerCase()),
            ),
          )
          .orderBy(inventoryItems.createdAt)
          .limit(1);
        if (existing) {
          // The catalog is authoritative for the item's stats: backfill them onto
          // the matched row so a legacy free-text row (e.g. itemType 'equipment')
          // still lands with the right type and stats on the next find.
          await tx
            .update(inventoryItems)
            .set({
              quantity: existing.quantity + item.quantity,
              ...(catalog
                ? {
                    itemType: catalog.itemType,
                    weight: String(catalog.weight),
                    description: catalog.description,
                    properties: catalog.properties,
                    requiresAttunement: catalog.requiresAttunement,
                  }
                : {}),
              updatedAt: new Date(),
            })
            .where(eq(inventoryItems.id, existing.id));
        } else {
          await tx.insert(inventoryItems).values({
            characterId,
            name: canonicalName,
            itemType: catalog?.itemType ?? 'equipment',
            quantity: item.quantity,
            weight: catalog ? String(catalog.weight) : '0',
            description: catalog?.description ?? 'Found in the story',
            properties: catalog?.properties ?? null,
            requiresAttunement: catalog?.requiresAttunement ?? false,
          });
        }
        // #463: the sheet Inventory tab reads character_equipment, not
        // inventory_items (inventory-source-of-truth.md, Part B). Mirror the
        // grant so a story pickup actually appears on the sheet.
        const [sheetRow] = await tx
          .select({ id: characterEquipment.id, quantity: characterEquipment.quantity })
          .from(characterEquipment)
          .where(
            and(
              eq(characterEquipment.characterId, characterId),
              eq(sql`lower(${characterEquipment.itemName})`, canonicalName.toLowerCase()),
            ),
          )
          .orderBy(characterEquipment.createdAt)
          .limit(1);
        if (sheetRow) {
          await tx
            .update(characterEquipment)
            .set({
              quantity: (sheetRow.quantity ?? 1) + item.quantity,
              updatedAt: new Date(),
            })
            .where(eq(characterEquipment.id, sheetRow.id));
        } else {
          await tx.insert(characterEquipment).values({
            characterId,
            itemName: canonicalName,
            itemType: catalog?.itemType ?? 'equipment',
            quantity: item.quantity,
          });
        }
      } else {
        const rows = await tx
          .select({ id: inventoryItems.id, quantity: inventoryItems.quantity })
          .from(inventoryItems)
          .where(
            and(
              eq(inventoryItems.characterId, characterId),
              eq(sql`lower(${inventoryItems.name})`, canonicalName.toLowerCase()),
            ),
          )
          .orderBy(inventoryItems.createdAt);
        let remaining = item.quantity;
        for (const row of rows) {
          if (remaining <= 0) break;
          if (row.quantity <= remaining) {
            await tx.delete(inventoryItems).where(eq(inventoryItems.id, row.id));
            remaining -= row.quantity;
          } else {
            await tx
              .update(inventoryItems)
              .set({ quantity: row.quantity - remaining, updatedAt: new Date() })
              .where(eq(inventoryItems.id, row.id));
            remaining = 0;
          }
        }
        // #463: mirror the loss onto the sheet's table too.
        const sheetRows = await tx
          .select({ id: characterEquipment.id, quantity: characterEquipment.quantity })
          .from(characterEquipment)
          .where(
            and(
              eq(characterEquipment.characterId, characterId),
              eq(sql`lower(${characterEquipment.itemName})`, canonicalName.toLowerCase()),
            ),
          )
          .orderBy(characterEquipment.createdAt);
        let sheetRemaining = item.quantity;
        for (const row of sheetRows) {
          if (sheetRemaining <= 0) break;
          const q = row.quantity ?? 1;
          if (q <= sheetRemaining) {
            await tx.delete(characterEquipment).where(eq(characterEquipment.id, row.id));
            sheetRemaining -= q;
          } else {
            await tx
              .update(characterEquipment)
              .set({ quantity: q - sheetRemaining, updatedAt: new Date() })
              .where(eq(characterEquipment.id, row.id));
            sheetRemaining = 0;
          }
        }
      }
      anyApplied = true;
    }
    return anyApplied ? 'applied' : 'already_applied';
  });
  // #130: broadcast after the transaction commits, so the sheet's refetch
  // sees the new inventory instead of the stale one. A failed broadcast must
  // not fail the apply: the write already landed.
  if (outcome === 'applied') {
    try {
      const { publishStoryCharacterUpdate } = await import('./story-broadcast.js');
      publishStoryCharacterUpdate(sessionId, 'story_items');
    } catch (broadcastError) {
      logger.warn({
        msg: 'DM_STORY_ITEMS_BROADCAST_FAILED',
        sessionId,
        characterId,
        error: broadcastError instanceof Error ? broadcastError.message : String(broadcastError),
      });
    }
  }
  return outcome;
}

/** Reads the reply's `items` and applies them for the session's own character. */
export async function applyStoryItems(input: {
  userId: string;
  sessionId: string;
  items: unknown;
  /** The persisted DM reply row, used as the per-reply idempotency key. */
  dialogueId?: string;
  /** The reply asks for a roll: the outcome is not known yet, so nothing changes hands yet. */
  rollRequested?: boolean;
}): Promise<StoryItemsOutcome> {
  const { userId, sessionId } = input;
  // An empty list is the model saying "nothing changes hands": a no-op, not an error.
  if (Array.isArray(input.items) && input.items.length === 0) return 'already_applied';
  const character = await ownedSessionCharacter(sessionId, userId);
  const message = character ? await playerMessage(sessionId) : null;
  let outcome: StoryItemsOutcome;
  if (!character) outcome = 'no_character';
  // The movement belongs to the roll's result, which arrives as its own player message.
  else if (input.rollRequested) outcome = 'roll_pending';
  else if (!validItems(input.items)) outcome = 'invalid_items';
  // No saved player message, no key to apply once against: the turn answers nothing the player did.
  else if (!message?.createdAt) outcome = 'no_player_message';
  else {
    let purse: number | undefined;
    outcome = await applyStoryItemsOnce({
      characterId: character.id,
      userId,
      sessionId,
      dialogueId: input.dialogueId ?? message.id,
      playerMessageAt: message.createdAt,
      items: input.items,
      onPurse: (gold) => {
        purse = gold;
      },
    });
    if (purse !== undefined && input.items.some((item) => goldAmount(item) !== null)) {
      await ensureGoldNotices({
        sessionId,
        userId,
        characterId: character.id,
        playerMessageAt: message.createdAt,
        storyReplyId: input.dialogueId,
        purse,
      });
    }
  }
  logger.info({
    msg: 'DM_STORY_ITEMS',
    sessionId,
    characterId: character?.id ?? null,
    count: Array.isArray(input.items) ? input.items.length : 0,
    outcome,
  });
  return outcome;
}

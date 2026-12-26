/**
 * #218 step 1: a spell the player casts in the story, and the DM turn's gate allows, spends its
 * slot on the sheet. The server is the one writer (`SpellSlotsService.spendStoryCastSlots`); the
 * sheet reads `character_spell_slots` on its next load.
 *
 * The lowest slot left at or above the spell's level. A cantrip spends nothing, and neither does a ritual the
 * player says they cast as a ritual (RP-13) — but only for a class with ritual casting (#217
 * FIX round 3). Refusing a cast with no slot left is not handled here; the refusal check below owns the 2014 5e slot rules.
 */

import { castsOnlyAsRitual } from './castable-spells.js';
import { isStoryHealingSpellId } from '../../../../shared/player-combat-spells.js';
import { STORY_CAST_LINE_CONTEXT } from '../../../../shared/story-cast-line.js';
import { resolveCatalogSpell } from '../../data/spellData.js';
import { logger } from '../../lib/logger.js';
import { slotUsageAtOrAfter } from '../spell-slots/slot-usage-time.js';
import { SpellSlotsService } from '../spell-slots-service.js';

import type { AllowedCasts } from './dm-feature-gate.js';

/** Classes with ritual casting in 2014 5e (SRD 5.1): a ritual cast as a ritual needs no
 *  slot. Sorcerer, Ranger, Paladin get nothing; Warlock only via Book of Ancient Secrets,
 *  which is not tracked — so warlock gets no exemption here. */
const RITUAL_CASTING_CLASSES = new Set(['wizard', 'cleric', 'druid', 'bard']);

/**
 * "I cast it as a ritual" — but "not as a ritual" must not count. The negation
 * is checked first, so "I cast Detect Magic, not as a ritual" is never a ritual cast.
 * `n't` carries no leading `\b` on purpose: in contractions (don't/can't/won't) the `n`
 * is glued to a word character, so `\b` before it never matches and the negation would
 * be missed — "I don't cast Detect Magic as a ritual" must not count as a ritual cast.
 */
const RITUAL_DECLINED = /(?:\bnot\b|n't\b|\bwithout\b|\bnever\b)[\w\s,]{0,24}\bas\s+a\s+ritual\b/i;

function isCastAsRitual(input: string): boolean {
  return (
    /\bas\s+a\s+ritual\b/i.test(input) ||
    /\britually\b/i.test(input) ||
    /\britual\s+casting\b/i.test(input)
  );
}

/**
 * The class that granted the spell: `character_spells.source_class_id`, else the
 * character's own class. Drives the ritual-casting rule below.
 */
async function castingClassName(
  characterId: string,
  characterClass: string | null,
  spellName: string,
): Promise<string> {
  const { db } = await import('../../../../db/client');
  const { and, eq, sql } = await import('drizzle-orm');
  const { characterSpells, spells, classes } = await import('../../../../db/schema/index');
  const [row] = await db
    .select({ name: classes.name })
    .from(characterSpells)
    .innerJoin(spells, eq(characterSpells.spellId, spells.id))
    .innerJoin(classes, eq(characterSpells.sourceClassId, classes.id))
    .where(
      and(
        eq(characterSpells.characterId, characterId),
        eq(sql`lower(${spells.name})`, spellName.toLowerCase()),
      ),
    )
    .limit(1);
  return (row?.name ?? characterClass ?? '').toLowerCase();
}

/**
 * A ritual that takes no slot: the class has ritual casting, and the player says so, or the spell
 * is in a wizard's book and not prepared, so a ritual is the only legal cast (#2291). The gate and
 * the spend below share this rule.
 */
async function isRitualCast(
  character: AllowedCasts['character'],
  spellName: string,
  playerInput: string | undefined,
): Promise<boolean> {
  if (!resolveCatalogSpell(spellName, spellName)?.ritual) return false;
  const className = await castingClassName(character.id, character.class, spellName);
  if (!RITUAL_CASTING_CLASSES.has(className)) return false;
  const input = playerInput ?? '';
  if (RITUAL_DECLINED.test(input)) return false;
  return isCastAsRitual(input) || castsOnlyAsRitual(character, spellName);
}

/**
 * The player message the turn answers: the session's newest player row. The client saves it
 * before the DM turn starts, and Retry re-sends that saved message without saving a new one.
 */
export async function playerMessage(
  sessionId: string,
): Promise<{ id: string; createdAt: Date | null; context: unknown; message: string } | null> {
  const { db } = await import('../../../../db/client');
  const { and, desc, eq } = await import('drizzle-orm');
  const { dialogueHistory } = await import('../../../../db/schema/index');
  const [row] = await db
    .select({
      id: dialogueHistory.id,
      createdAt: dialogueHistory.createdAt,
      context: dialogueHistory.context,
      message: dialogueHistory.message,
    })
    .from(dialogueHistory)
    .where(and(eq(dialogueHistory.sessionId, sessionId), eq(dialogueHistory.speakerType, 'player')))
    .orderBy(desc(dialogueHistory.createdAt))
    .limit(1);
  return row ?? null;
}

/** A spell the catalog does not hold has its level in the `spells` table, when it is there. */
async function storedSpellLevel(name: string): Promise<number | null> {
  const { db } = await import('../../../../db/client');
  const { eq, sql } = await import('drizzle-orm');
  const { spells } = await import('../../../../db/schema/index');
  const [row] = await db
    .select({ level: spells.level })
    .from(spells)
    .where(eq(sql`lower(${spells.name})`, name.toLowerCase()))
    .limit(1);
  return row?.level ?? null;
}

export async function spendStorySpellSlots(input: {
  userId: string;
  sessionId: string;
  playerInput: string;
  casts: AllowedCasts;
  /**
   * #2291: the healing spell is for a creature outside the party, so it is a cast like the others,
   * with the slot that the player named, if any.
   */
  tellsHealing?: { slotLevel: number | null } | null;
}): Promise<void> {
  const { userId, sessionId, playerInput, casts } = input;
  const message = await playerMessage(sessionId);
  // A dice-roll result is sent as the player's input, and its text is the DM's roll purpose
  // ("Arcana to cast Burning Hands: 15"): it reports a cast already spent for, never a new one.
  const diceRoll = (message?.context as { intent?: unknown } | null)?.intent === 'dice_roll';
  const outcomes = new Map<string, string>();
  const slotLevels = new Map<string, number>();
  const toSpend: Array<{ spellName: string; spellLevel: number; slotLevel?: number }> = [];
  for (const spellName of casts.spells) {
    const catalog = resolveCatalogSpell(spellName, spellName);
    // #2291: story-healing.ts takes the slot of a healing spell, together with the hit points.
    const isHealing = isStoryHealingSpellId(catalog?.id);
    if (isHealing && !input.tellsHealing) continue;
    const slotLevel = (isHealing && input.tellsHealing?.slotLevel) || undefined;
    const spellLevel = catalog?.level ?? (await storedSpellLevel(spellName));
    if (diceRoll) outcomes.set(spellName, 'dice_roll');
    else if (spellLevel === null) outcomes.set(spellName, 'unknown_level');
    else if (spellLevel === 0) outcomes.set(spellName, 'cantrip');
    else if (await isRitualCast(casts.character, spellName, playerInput))
      outcomes.set(spellName, 'ritual');
    else toSpend.push({ spellName, spellLevel, ...(slotLevel ? { slotLevel } : {}) });
  }
  let anySlotSpent = false;
  if (toSpend.length) {
    const spent = await SpellSlotsService.spendStoryCastSlots({
      characterId: casts.character.id,
      userId,
      sessionId,
      since: message?.createdAt ?? null,
      spells: toSpend,
    });
    toSpend.forEach(({ spellName }, index) => {
      const cast = spent[index];
      outcomes.set(spellName, cast?.outcome ?? 'unknown');
      if (cast?.outcome === 'spent') slotLevels.set(spellName, cast.slotLevel);
    });
    anySlotSpent = slotLevels.size > 0;
    if (
      toSpend.some(
        ({ spellName }) =>
          slotLevels.has(spellName) && resolveCatalogSpell(spellName)?.id === 'mage-armor',
      )
    ) {
      const { applyMageArmor } = await import('../character/character-armor-class.js');
      await applyMageArmor(casts.character.id);
    }
  }
  // #1085: a spent slot is sheet state like damage/items/XP — the live sheet
  // only refreshes on `character_state_updated`, and no publish followed a
  // story slot spend, so the slots panel went stale. Only an actual spend
  // publishes (already_spent / no_slot moved nothing). A failed broadcast
  // must not fail the spend: the write already landed.
  if (anySlotSpent) {
    try {
      const { publishStoryCharacterUpdate } = await import('./story-broadcast.js');
      publishStoryCharacterUpdate(sessionId, 'story_slots');
    } catch (broadcastError) {
      logger.warn({
        msg: 'DM_STORY_SLOT_SPEND_BROADCAST_FAILED',
        sessionId,
        characterId: casts.character.id,
        error: broadcastError instanceof Error ? broadcastError.message : String(broadcastError),
      });
    }
  }
  await postStoryCastLines({
    userId,
    sessionId,
    since: message?.createdAt ?? null,
    casts,
    outcomes,
    slotLevels,
  });
  for (const [spellName, outcome] of outcomes) {
    logger.info({
      msg: 'DM_STORY_SLOT_SPEND',
      sessionId,
      characterId: casts.character.id,
      spellName,
      outcome,
    });
  }
  // #709: a newly cast concentration spell starts concentration (2014). The loop
  // is the gate-allowed cast list, so a refused cast never starts it. An outcome
  // that spent no slot starts nothing: a dice-roll report replays a cast an
  // earlier turn already spent for, a Retry replays the same message (the spend
  // reports `already_spent`), and `no_slot` means the ledger had nothing left
  // to spend. Re-firing on any of them would resurrect a concentration broken
  // since. A new concentration replaces any previous one: one spell at a time.
  // #772: a cantrip spends no slot, so it never reports `already_spent`; the
  // once-per-message guard in startConcentrationOnCast stops its Retry too.
  const { startConcentrationOnCast } = await import('../combat/spell-cast-concentration.js');
  for (const [spellName, outcome] of outcomes) {
    if (outcome === 'dice_roll' || outcome === 'already_spent' || outcome === 'no_slot') continue;
    const catalog = resolveCatalogSpell(spellName, spellName);
    if (catalog?.concentration) {
      await startConcentrationOnCast(sessionId, casts.character.id, {
        name: catalog.name,
        id: catalog.id,
      });
    }
  }
}

/**
 * #1872: the engine line of a story cast, as a story Lay on Hands has one: a system row in the
 * chat ("Magic Missile: 1st-level slot spent, 1 of 2 left."). A cast that spent no slot says so
 * (a cantrip, a ritual). A replayed message (`already_spent`), a dice-roll report and a cast with
 * no slot row print nothing new: the first spend posted its line, and the id seed is the same.
 */
async function postStoryCastLines(input: {
  userId: string;
  sessionId: string;
  since: Date | null;
  casts: AllowedCasts;
  outcomes: Map<string, string>;
  slotLevels: Map<string, number>;
}): Promise<void> {
  const { userId, sessionId, since, casts, outcomes, slotLevels } = input;
  for (const [spellName, outcome] of outcomes) {
    try {
      const catalog = resolveCatalogSpell(spellName, spellName);
      const name = catalog?.name ?? spellName;
      let text: string | null = null;
      if (outcome === 'cantrip') text = `${name}: cantrip, no slot spent.`;
      else if (outcome === 'ritual') text = `${name}: cast as a ritual, no slot spent.`;
      else if (outcome === 'spent') {
        const level = slotLevels.get(spellName);
        if (level === undefined) continue;
        const { db } = await import('../../../../db/client');
        const { and, eq } = await import('drizzle-orm');
        const { characterSpellSlots } = await import('../../../../db/schema/index');
        const [slot] = await db
          .select({
            totalSlots: characterSpellSlots.totalSlots,
            usedSlots: characterSpellSlots.usedSlots,
          })
          .from(characterSpellSlots)
          .where(
            and(
              eq(characterSpellSlots.characterId, casts.character.id),
              eq(characterSpellSlots.spellLevel, level),
            ),
          )
          .limit(1);
        text = slot
          ? `${name}: ${ordinal(level)}-level slot spent, ${Math.max(0, slot.totalSlots - slot.usedSlots)} of ${slot.totalSlots} left.`
          : `${name}: ${ordinal(level)}-level slot spent.`;
      }
      if (!text) continue;
      const { postEngineChatLine } = await import('../engine-chat-line.js');
      await postEngineChatLine({
        sessionId,
        userId,
        idSeed: `story-cast:${sessionId}:${since ? since.toISOString() : 'none'}:${casts.character.id}:${name}`,
        text,
        context: { ...STORY_CAST_LINE_CONTEXT },
      });
    } catch (error) {
      // The slot already moved: a lost line must not fail the spend.
      logger.warn({ msg: 'DM_STORY_CAST_LINE_FAILED', sessionId, spellName, error });
    }
  }
}

/**
 * #217 (RP-11): which of the gate-allowed casts have no slot left to spend. The spend
 * below runs after the reply is allowed, so it cannot refuse — the gate calls this first.
 * 2014 5e rules (FIX round 3):
 * - Upcasting: a slot of the spell's level OR HIGHER pays. Refuse only when every row
 *   at the spell's level and above is spent.
 * - Rituals: a ritual cast as a ritual needs no slot, but only for a class with ritual
 *   casting (wizard/cleric/druid/bard). "not as a ritual" is not a ritual cast.
 * - Pact magic: a warlock's slot rows are the pact slots (#397), so the same check holds.
 * Fails open, as the gate's header requires:
 * - no `character_spell_slots` rows at all: a first cast initializes them in the spend;
 * - an unknown spell level, a cantrip, and a dice-roll report (a cast the turn already
 *   spent — refusing it would punish reporting the roll);
 * - a retried turn: retry replays the same saved player message, and the spend's own
 *   `already_spent` rule (a usage-log row at or after the message) means its casts are paid for.
 */
export async function spellsWithNoSlot(input: {
  character: AllowedCasts['character'];
  sessionId: string | undefined;
  playerInput: string | undefined;
  spells: string[];
  /** The slot that the player named: no other one pays (#2291). */
  slotLevel?: number | null;
}): Promise<Array<{ name: string; level: number }>> {
  const { character, sessionId, playerInput, spells } = input;
  if (!sessionId || !spells.length) return [];
  const message = await playerMessage(sessionId);
  if ((message?.context as { intent?: unknown } | null)?.intent === 'dice_roll') return [];
  const { db } = await import('../../../../db/client');
  const { and, eq, gte } = await import('drizzle-orm');
  const { characterSpellSlots, spellSlotUsageLog } = await import('../../../../db/schema/index');
  // Retry replays the same saved player message without saving a new one: if its casts were
  // already spent — a usage-log row at or after the message, the spend's own `already_spent`
  // rule — the ledger reads full because of that spend, not because of a new cast.
  if (message?.createdAt) {
    const [paid] = await db
      .select({ id: spellSlotUsageLog.id })
      .from(spellSlotUsageLog)
      .where(
        and(
          eq(spellSlotUsageLog.characterId, character.id),
          eq(spellSlotUsageLog.sessionId, sessionId),
          slotUsageAtOrAfter(message.createdAt),
        ),
      )
      .limit(1);
    if (paid) return [];
  }
  const refused: Array<{ name: string; level: number }> = [];
  for (const name of spells) {
    const catalog = resolveCatalogSpell(name, name);
    const level = catalog?.level ?? (await storedSpellLevel(name));
    if (level === null || level === 0) continue;
    if (await isRitualCast(character, name, playerInput)) continue;
    // Upcasting: refuse only when no slot at the spell's level or higher remains.
    const rows = await db
      .select({
        spellLevel: characterSpellSlots.spellLevel,
        totalSlots: characterSpellSlots.totalSlots,
        usedSlots: characterSpellSlots.usedSlots,
      })
      .from(characterSpellSlots)
      .where(
        and(
          eq(characterSpellSlots.characterId, character.id),
          gte(characterSpellSlots.spellLevel, level),
        ),
      );
    if (!rows.length) continue;
    const pays = (row: (typeof rows)[number]): boolean =>
      row.usedSlots < row.totalSlots && (!input.slotLevel || row.spellLevel === input.slotLevel);
    if (rows.some(pays)) continue;
    refused.push({ name, level });
  }
  return refused;
}

/** The one line a cast refused for lack of a slot gets (#217, RP-11). */
export function slotRefusalLine(characterName: string, spellName: string, level: number): string {
  return `${characterName} can't cast ${spellName}: no ${ordinal(level)}-level spell slots left.`;
}

const ordinal = (n: number): string => {
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
};

/**
 * #2291: a healing spell that the hero casts outside a fight, resolved before the DM is asked. On
 * main the slot went and nobody was healed.
 *
 * The slot, the hit points and the engine line are one transaction, and one player message pays for
 * one cast: a Retry, a double send and a failed DM answer find the first line and move nothing.
 * One exact form heals at once (`readStoryHealing`). Every other sentence with a healing cast is a
 * question with choices to tap, and nothing is spent before the tap.
 */
import { castableSpells, spellKey } from './castable-spells.js';
import { ownedSessionCharacter } from './dm-feature-gate.js';
import { choicesFor, readStoryHealing } from './story-healing-words.js';
import { playerMessage, slotRefusalLine, spellsWithNoSlot } from './story-spell-slots.js';
import { abilityModifier } from '../../../../shared/ability-modifier.js';
import { healingChoices } from '../../../../shared/healing-choices.js';
import { healingSentence, type HealingRestored } from '../../../../shared/healing-line.js';
import { isStoryHealingSpellId } from '../../../../shared/player-combat-spells.js';
import { slotOrdinal } from '../../../../shared/slot-ordinal.js';
import { getSpellById, resolveCatalogSpell, type Spell } from '../../data/spellData.js';
import { spellcastingAbilityOf } from '../combat/combat-rules.js';
import { extractSpellIdFromPrompt, withoutSpellCastTag } from '../combat/spell-cast-tag.js';

import type { StoryHealing } from './story-healing-reply.js';

interface PartyMember {
  characterId: string;
  name: string;
  currentHp: number;
  maxHp: number;
  dead: boolean;
}

/** `slotLevel` is the level in the player's words, else null: the lowest slot left. */
type Wish = { spells: Spell[]; slotLevel: number | null } & (
  | { kind: 'heal'; targets: PartyMember[] }
  | { kind: 'tells' }
  | { kind: 'question'; why?: string }
);

const asks = (line: string): StoryHealing => ({ kind: 'asks', line });

/** The question with its choices. `readStoryHealing` reads each choice, so a tap sends only its text. */
function question(
  party: readonly PartyMember[],
  spells: readonly Spell[],
  slotLevel: number | null,
  why = `Who gets ${spells.map((spell) => spell.name).join(' or ')}?`,
): StoryHealing {
  const missing = (member: PartyMember): number => 1 - member.currentHp / Math.max(1, member.maxHp);
  const targets = party
    .filter((member) => !member.dead)
    .sort((a, b) => missing(b) - missing(a))
    .map((member) => (member === party[0] ? 'myself' : member.name));
  const choices = healingChoices(choicesFor(spells, targets, slotLevel));
  return asks(`${why} Nothing is spent yet.\n\n${choices}`);
}

/** What the player wants, or an answer for the player, or null: no healing spell of the hero's. */
function readWish(
  playerInput: string,
  party: readonly PartyMember[],
  held: readonly string[],
): Wish | null {
  const isHurt = (member: PartyMember): boolean => !member.dead && member.currentHp < member.maxHp;
  const hurt = party.filter(isHurt);

  const sheetSpell = resolveCatalogSpell(extractSpellIdFromPrompt(playerInput) ?? '');
  if (sheetSpell) {
    if (!held.includes(sheetSpell.id)) return null;
    const sheet = { spells: [sheetSpell], slotLevel: null };
    const isForMany = (sheetSpell.healingTargets ?? 1) > 1;
    if (!hurt.length) {
      return { ...sheet, kind: 'question', why: 'Nobody in your party is hurt.' };
    }
    if (!isForMany && hurt.length > 1) return { ...sheet, kind: 'question' };
    return { ...sheet, kind: 'heal', targets: hurt };
  }

  const words = readStoryHealing(
    playerInput,
    party.map((member) => ({ id: member.characterId, name: member.name, hurt: isHurt(member) })),
  );
  if (!words) return null;
  const { slotLevel } = words;
  // Not on the sheet, or not prepared: the gate refuses it with its own words.
  const spells = (words.kind === 'question' ? words.spellIds : [words.spellId])
    .filter((id) => held.includes(id))
    .map((id) => getSpellById(id)!);
  if (!spells.length) return null;
  if (words.kind !== 'heal') {
    return { kind: words.kind === 'outside' ? 'tells' : 'question', spells, slotLevel };
  }
  const targets = party.filter((member) => words.targetIds.includes(member.characterId));
  return { kind: 'heal', spells, slotLevel, targets };
}

/** Resolves the healing spell of a story turn, or null when the message casts none. */
export async function resolveStoryHealing(input: {
  playerInput: string;
  sessionId: string;
  userId: string;
}): Promise<StoryHealing | null> {
  const { playerInput, sessionId, userId } = input;
  // No database work for a message that has nothing to do with healing.
  if (!/heal|cure wounds/i.test(playerInput)) return null;

  const message = await playerMessage(sessionId);
  // The line and the slot are kept for the saved message, so the turn must answer that one. A dice
  // result can name a healing spell and is never a cast.
  if (
    !message?.createdAt ||
    withoutSpellCastTag(message.message).trim() !== withoutSpellCastTag(playerInput).trim() ||
    (message.context as { intent?: unknown } | null)?.intent === 'dice_roll'
  ) {
    return null;
  }
  const character = await ownedSessionCharacter(sessionId, userId);
  if (!character) return null;

  const { db } = await import('../../../../db/client');
  const { and, eq } = await import('drizzle-orm');
  const { characterSpellSlots, combatEncounters, dialogueHistory, gameSessions } =
    await import('../../../../db/schema/index');
  const { engineLineUuid, postEngineChatLine } = await import('../engine-chat-line.js');
  const idSeed = `story-healing:${sessionId}:${message.id}`;
  const hero = { id: character.id, name: character.name };
  const storedLine = async (): Promise<StoryHealing | null> => {
    const [row] = await db
      .select({ line: dialogueHistory.message })
      .from(dialogueHistory)
      .where(eq(dialogueHistory.id, engineLineUuid(idSeed)))
      .limit(1);
    return row ? { kind: 'healed', line: row.line, hero } : null;
  };
  const before = await storedLine();
  if (before) return before;

  const [session] = await db
    .select({ status: gameSessions.status })
    .from(gameSessions)
    .where(eq(gameSessions.id, sessionId))
    .limit(1);
  const [fight] = await db
    .select({ id: combatEncounters.id })
    .from(combatEncounters)
    .where(and(eq(combatEncounters.sessionId, sessionId), eq(combatEncounters.status, 'active')))
    .limit(1);
  if (session?.status === 'completed' || fight) return null;

  const held = [...new Set((await castableSpells(character)).map(spellKey))].filter((id) =>
    isStoryHealingSpellId(id),
  );
  const { CompanionService } = await import('../session/companion-service.js');
  const { CharacterVitalsService } = await import('../character-vitals-service.js');
  const companions = await CompanionService.activeCompanions(sessionId, userId);
  const party: PartyMember[] = [];
  for (const { characterId, name } of [
    { characterId: character.id, name: character.name },
    ...companions,
  ]) {
    const vitals = await CharacterVitalsService.getVitals(characterId, userId);
    party.push({
      characterId,
      name,
      currentHp: vitals.currentHitPoints,
      maxHp: vitals.maxHitPoints,
      dead: vitals.vitalState === 'dead',
    });
  }

  const wish = readWish(playerInput, party, held);
  if (!wish) return null;
  const [caster] = party;
  if (caster.dead || caster.currentHp <= 0) {
    return asks(
      `${caster.name} is ${caster.dead ? 'dead' : 'at 0 hit points'} and cannot cast a spell. Nothing was spent.`,
    );
  }
  const { spells, slotLevel } = wish;
  const [spell] = spells;
  if (slotLevel !== null && slotLevel < spell.level) {
    return asks(`${spell.name} needs a slot of level ${spell.level} or higher. Nothing was spent.`);
  }
  if (wish.kind !== 'heal') {
    const names = spells.map(({ name }) => name);
    const noSlot = await spellsWithNoSlot({
      character,
      sessionId,
      playerInput,
      spells: names,
      slotLevel,
    });
    if (noSlot.length === names.length) {
      return asks(slotRefusalLine(character.name, spell.name, slotLevel ?? spell.level));
    }
    return wish.kind === 'tells'
      ? { kind: 'tells', slotLevel }
      : question(party, spells, slotLevel, wish.why);
  }
  const { targets } = wish;
  const { healingRefusal } = await import('../combat/healing-spell.js');
  const refusal = healingRefusal(
    spell,
    targets.map((target) => ({
      name: target.name,
      participantType: 'player',
      maxHp: target.maxHp,
      status: {
        currentHp: target.currentHp,
        isConscious: target.currentHp > 0,
        deathSavesSuccesses: 0,
        deathSavesFailures: target.dead ? 3 : 0,
      },
    })),
  );
  if (refusal) return asks(`${spell.name}: ${refusal.why}. Nothing was spent.`);

  const { transactionContext } = await import('../../../../db/transaction-context');
  const { getParticipantAbilityProfile } = await import('../combat/data-access.js');
  const { lifeClericLevel, rollHealingSpell } = await import('../combat/healing-spell.js');
  const { BLESSED_HEALER, blessedHealerHitPoints } =
    await import('../../../../shared/class-healing-features.js');
  const { SpellSlotsService } = await import('../spell-slots-service.js');
  const profile = await getParticipantAbilityProfile({ characterId: character.id });
  const modifier = abilityModifier(profile.scores[spellcastingAbilityOf(profile.className)] ?? 10);
  const lifeLevel = await lifeClericLevel(character.id);

  const afterCommit: Array<() => void> = [];
  const result = await db.transaction((tx) =>
    transactionContext.run(
      { database: tx, afterCommit },
      async (): Promise<StoryHealing | null> => {
        // Locks the hero, so a second request for this message waits and then finds the first spend.
        const [spent] = await SpellSlotsService.spendStoryCastSlots({
          characterId: character.id,
          userId,
          sessionId,
          since: message.createdAt,
          spells: [
            {
              spellName: spell.name,
              spellLevel: spell.level,
              ...(slotLevel !== null ? { slotLevel } : {}),
            },
          ],
        });
        if (spent.outcome !== 'spent') {
          return spent.outcome === 'already_spent'
            ? storedLine()
            : asks(slotRefusalLine(character.name, spell.name, slotLevel ?? spell.level));
        }
        const healed: Array<{ target: PartyMember; healing: HealingRestored; newHp: number }> = [];
        for (const target of targets) {
          const roll = rollHealingSpell(spell, spent.slotLevel, modifier, lifeLevel);
          // Read again under the lock: another writer may have moved the hit points.
          const now = await CharacterVitalsService.getVitals(target.characterId, userId);
          const vitals = await CharacterVitalsService.heal(target.characterId, userId, roll.total);
          healed.push({
            target,
            newHp: vitals.currentHitPoints,
            healing: {
              dice: roll.dice,
              modifier: roll.modifier,
              rolled: roll.total - roll.disciple,
              restored: vitals.currentHitPoints - now.currentHitPoints,
              ...(now.currentHitPoints === 0 && vitals.currentHitPoints > 0 ? { woke: true } : {}),
              ...(roll.disciple ? { disciple: roll.disciple } : {}),
              ...(roll.supreme ? { supreme: true } : {}),
            },
          });
        }
        const other = healed.find(
          ({ target, healing }) => target.characterId !== character.id && healing.restored > 0,
        );
        const blessed = blessedHealerHitPoints(lifeLevel, spent.slotLevel);
        const sentences = healed.map(({ target, healing, newHp }) =>
          healingSentence(target.name, healing, newHp),
        );
        if (other && blessed) {
          const own = await CharacterVitalsService.getVitals(character.id, userId);
          const after = await CharacterVitalsService.heal(character.id, userId, blessed);
          const restored = after.currentHitPoints - own.currentHitPoints;
          if (restored > 0) {
            sentences.push(
              `${character.name} regains ${restored} hit points (${BLESSED_HEALER}) and is now at ${after.currentHitPoints} HP.`,
            );
          }
        }
        const [slot] = await db
          .select({ total: characterSpellSlots.totalSlots, used: characterSpellSlots.usedSlots })
          .from(characterSpellSlots)
          .where(
            and(
              eq(characterSpellSlots.characterId, character.id),
              eq(characterSpellSlots.spellLevel, spent.slotLevel),
            ),
          );
        const line = `${spell.name}: ${sentences.join(' ')} ${slotOrdinal(spent.slotLevel)}-level slot spent, ${slot.total - slot.used} of ${slot.total} left.`;
        await postEngineChatLine({
          sessionId,
          userId,
          idSeed,
          text: line,
          context: { intent: 'story_healing', origin: 'story' },
        });
        return { kind: 'healed', line, hero };
      },
    ),
  );
  for (const publish of afterCommit) publish();
  if (result?.kind === 'healed') {
    const { publishStoryCharacterUpdate } = await import('./story-broadcast.js');
    publishStoryCharacterUpdate(sessionId, 'story_healing');
  }
  return result;
}

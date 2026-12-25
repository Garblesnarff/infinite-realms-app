/**
 * #2291: a healing spell that the hero casts outside a fight, resolved before the DM is asked. On
 * main the slot went and nobody was healed.
 *
 * The slot, the hit points and the engine line are one transaction, and one player message pays for
 * one cast: a Retry, a double send and a failed DM answer find the first line and move nothing.
 * Words are read by the closed form of a fight (`readDeclaredHeals`): when it does not explain them,
 * the player is asked and nothing is spent.
 */
import { castableSpells, spellKey } from './castable-spells.js';
import { castsInWords, ownedSessionCharacter } from './dm-feature-gate.js';
import { playerMessage, slotRefusalLine } from './story-spell-slots.js';
import { abilityModifier } from '../../../../shared/ability-modifier.js';
import { healingSentence, type HealingRestored } from '../../../../shared/healing-line.js';
import {
  STORY_HEALING_SPELLS,
  isPlayerCombatHealingSpellId,
  isStoryHealingSpellId,
} from '../../../../shared/player-combat-spells.js';
import { slotOrdinal } from '../../../../shared/slot-ordinal.js';
import { getSpellById, resolveCatalogSpell, type Spell } from '../../data/spellData.js';
import { chooseHealingSpell, readDeclaredHeals } from '../../tactical/declared-heal.js';
import { spellcastingAbilityOf } from '../combat/combat-rules.js';
import { extractSpellIdFromPrompt, withoutSpellCastTag } from '../combat/spell-cast-tag.js';

import type { StoryHealing } from './story-healing-reply.js';
import type { DigestEntity, TacticalDigest } from '../../tactical/digest-parse.js';

interface PartyMember {
  characterId: string;
  name: string;
  currentHp: number;
  maxHp: number;
  dead: boolean;
}

interface WantedHeal {
  spell: Spell;
  targets: PartyMember[];
  /** The slot level in the player's words, else null: the lowest slot left. */
  slotLevel: number | null;
}

const NAMED_SPELL = new RegExp(
  String.raw`\b(?:${STORY_HEALING_SPELLS.map((spell) => spell.name).join('|')})\b`,
  'i',
);
/** Prayer of Healing takes ten minutes, so the reader of a fight does not know it. */
const PRAYER =
  /^i cast (?:a |the )?prayer of healing(?: on (?:myself|me|us|everyone|everybody|all of us|the party|my party))?[.!]?$/i;

const asks = (line: string): StoryHealing => ({ kind: 'asks', line });

/** The party as the closed form reads a board: nobody on it is an enemy, and all stand together. */
function boardOf(party: readonly PartyMember[]): { digest: TacticalDigest; actor: DigestEntity } {
  const entities = new Map(
    party.map(({ characterId, name }): [string, DigestEntity] => [
      characterId,
      {
        id: characterId,
        name,
        x: 0,
        y: 0,
        movementRemaining: 0,
        speedFeet: 0,
        relations: new Map(),
      },
    ]),
  );
  return {
    digest: { entities, aliases: new Map(), ambiguousAliases: new Map(), activeId: null },
    actor: entities.get(party[0].characterId)!,
  };
}

/** What the player wants, a question for the player, or null: no healing spell of the hero's. */
function readWish(
  playerInput: string,
  party: readonly PartyMember[],
  held: readonly string[],
): WantedHeal | StoryHealing | null {
  const hurt = party.filter((member) => !member.dead && member.currentHp < member.maxHp);
  const example = (spell: string): string =>
    `For example: "I cast ${spell} on ${party[1]?.name ?? 'myself'}."`;

  const sheetSpell = resolveCatalogSpell(extractSpellIdFromPrompt(playerInput) ?? '');
  if (sheetSpell) {
    if (!isStoryHealingSpellId(sheetSpell.id)) return null;
    const isGroup = (sheetSpell.healingTargets ?? 1) > 1;
    if (!isGroup && hurt.length > 1) {
      return asks(`Who do you heal? Nothing was spent. ${example(sheetSpell.name)}`);
    }
    // With nobody hurt the hero stands for the party, and the refusal below names the reason.
    return { spell: sheetSpell, targets: hurt.length ? hurt : [party[0]], slotLevel: null };
  }

  if (PRAYER.test(playerInput.trim())) {
    return {
      spell: getSpellById('prayer-of-healing')!,
      targets: hurt.length ? hurt : [party[0]],
      slotLevel: null,
    };
  }
  const board = boardOf(party);
  const declared = readDeclaredHeals(playerInput, board.digest, board.actor);
  const howTo = (): StoryHealing => {
    const named = NAMED_SPELL.exec(playerInput)?.[0];
    const spell = resolveCatalogSpell(named, named) ?? getSpellById(held[0]);
    return asks(
      `Which healing spell do you cast, and on whom? Nothing was spent. You can heal ${party.map((member) => member.name).join(', ')}. ${example(spell?.name ?? 'Cure Wounds')}`,
    );
  };
  // The gate would take these words for a cast, and a cast that nobody resolves is a slot for nothing.
  const castsHealing = castsInWords(playerInput).some((name) =>
    isStoryHealingSpellId(spellKey(name)),
  );
  if (!declared) return castsHealing ? howTo() : null;
  // "I heal the old man with herbs" names no spell. It costs nothing, so it stays with the story.
  if (!declared.heal) return NAMED_SPELL.test(playerInput) ? howTo() : null;
  if (!declared.heal.spellId && !held.length) return null;
  // One message pays for one cast.
  if (/\bcast/i.test(declared.rest)) {
    return asks('Cast one spell in each message. Nothing was spent.');
  }
  const spellId = chooseHealingSpell(
    held.filter((id) => isPlayerCombatHealingSpellId(id)),
    declared.heal,
    board,
    false,
  );
  const spell = getSpellById(spellId ?? '');
  const named = party.filter((member) => declared.heal!.targetIds.includes(member.characterId));
  if (!spell || !named.length) return howTo();
  return { spell, targets: named, slotLevel: declared.heal.slotLevel };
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
  const storedLine = async (): Promise<StoryHealing | null> => {
    const [row] = await db
      .select({ line: dialogueHistory.message })
      .from(dialogueHistory)
      .where(eq(dialogueHistory.id, engineLineUuid(idSeed)))
      .limit(1);
    return row ? { kind: 'healed', line: row.line } : null;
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
  if (!wish || 'kind' in wish) return wish;
  const { spell, targets, slotLevel } = wish;
  // Not on the sheet, or not prepared: the gate refuses it with its own words.
  if (!held.includes(spell.id)) return null;
  if (slotLevel !== null && slotLevel < spell.level) {
    return asks(`${spell.name} needs a slot of level ${spell.level} or higher. Nothing was spent.`);
  }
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
        return { kind: 'healed', line };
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

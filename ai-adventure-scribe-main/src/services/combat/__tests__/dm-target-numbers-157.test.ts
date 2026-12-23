/**
 * #157: the fight facts and the history that the client sends to the DM follow "Show target
 * numbers". With the setting on, each string is the same as before this rule reached it.
 */
import { describe, expect, it } from 'vitest';

import { hideCheckTargetNumbers } from '../../../../shared/show-target-numbers';

import type { ChatMessage } from '@/types/game';

import { conversationHistoryFrom } from '@/hooks/ai/conversation-history';
import { setActiveClientFailureSessionId } from '@/services/client-failure-reporting';
import { dmFacingResolvedActions } from '@/services/combat/dm-resolved-action';
import { setSessionShowTargetNumbers } from '@/services/combat/session-target-numbers-store';

const roster = [
  { id: 'p', name: 'Mira' },
  { id: 'g', name: 'Goblin' },
] as never;

const attack = {
  actorIsPlayer: false,
  action: { actor_id: 'g', action_type: 'attack', target_ids: ['p'] },
  engineResult: {
    actorName: 'Goblin',
    targetName: 'Mira',
    hit: true,
    d20: 14,
    attackBonus: 4,
    totalAttackRoll: 18,
    targetAC: 16,
    baseAc: 14,
    coverBonus: 2,
    cover: 1,
    finalDamage: 5,
    damageType: 'slashing',
  },
};

const spell = {
  actorIsPlayer: true,
  action: { actor_id: 'p', action_type: 'cast_spell', target_ids: ['g'] },
  engineResult: {
    actorName: 'Mira',
    targetName: 'Goblin',
    spellName: 'Acid Splash',
    saveAbility: 'dex',
    saveRoll: 9,
    saveDC: 13,
    saved: false,
    finalDamage: 2,
    damageType: 'acid',
  },
};

const move = {
  actorIsPlayer: true,
  action: { actor_id: 'p', action_type: 'move', target_ids: [] },
  engineResult: {
    engineRows: [
      { id: 'r1', text: '⚙️ Engine: Goblin rolled 3 + 4 = 7 vs AC 16 against Mira — MISS.' },
    ],
  },
};

const ATTACK_FACT =
  'Goblin rolled 14 + 4 = 18 vs AC 14 (+2 half cover = 16) against Mira — HIT. 5 slashing damage.';
const SPELL_FACT =
  'Mira cast Acid Splash at Goblin. Acid Splash is a saving-throw spell: there was no attack ' +
  'roll, so there is no hit or miss. Goblin rolled a DEX save of 9 against DC 13. Goblin ' +
  'FAILED the save, so the spell took effect: 2 acid damage.';

const messages = [
  { sender: 'player', text: 'I swing. Is it AC 15, or higher than vs AC 15?' },
  { sender: 'system', text: 'Dexterity saving throw: 16 vs DC 15, SUCCESS' },
  { sender: 'system', text: 'Mira maintains concentration on Bless (CON save 14 vs DC 10).' },
  {
    sender: 'dm',
    text:
      'The blade lands.\n\n' +
      '⚙️ Engine: Mira rolled 12 + 5 = 17 vs AC 13 against Goblin — HIT. 6 slashing damage.',
  },
] as unknown as ChatMessage[];

describe('target numbers on (#157)', () => {
  it('leaves the fight facts as they were', () => {
    const [first, second, third] = dmFacingResolvedActions([attack, spell, move], roster) as any[];
    expect(first.engineFact).toBe(ATTACK_FACT);
    expect(first.engineResult).toEqual(attack.engineResult);
    expect(second.engineFact).toBe(SPELL_FACT);
    expect(second.engineResult.saveDC).toBe(13);
    expect(third.engineResult.engineLines).toEqual([move.engineResult.engineRows[0]!.text]);
  });

  it('leaves the history as it was', () => {
    expect(conversationHistoryFrom(messages).map((entry) => entry.content)).toEqual(
      messages.map((message) => message.text),
    );
  });
});

describe('target numbers off (#157)', () => {
  it('sends the DM no AC or DC, in words or in fields', () => {
    const facts = dmFacingResolvedActions([attack, spell, move], roster, false) as any[];
    expect(facts[0].engineFact).toBe(
      'Goblin rolled 14 + 4 = 18 against Mira — HIT. 5 slashing damage.',
    );
    expect(facts[1].engineFact).toContain('Goblin rolled a DEX save of 9. Goblin FAILED the save');
    expect(facts[2].engineResult.engineLines).toEqual([
      '⚙️ Engine: Goblin rolled 3 + 4 = 7 against Mira — MISS.',
    ]);
    expect(JSON.stringify(facts)).not.toMatch(/(vs|against) (AC|DC)|targetAC|baseAc|saveDC/);
    expect(attack.engineResult.targetAC).toBe(16);
  });

  it('resends engine history without the numbers and leaves player text alone', () => {
    expect(conversationHistoryFrom(messages, false).map((entry) => entry.content)).toEqual([
      messages[0]!.text,
      'Dexterity saving throw: 16, SUCCESS',
      'Mira maintains concentration on Bless (CON save 14).',
      'The blade lands.\n\n⚙️ Engine: Mira rolled 12 + 5 = 17 against Goblin — HIT. 6 slashing damage.',
    ]);
  });

  it('follows the value published for the open session, and no other', () => {
    setActiveClientFailureSessionId('session-b');
    setSessionShowTargetNumbers('session-a', false);
    expect(conversationHistoryFrom(messages)[1]!.content).toBe(messages[1]!.text);
    setSessionShowTargetNumbers('session-b', false);
    expect(conversationHistoryFrom(messages)[1]!.content).toBe(
      'Dexterity saving throw: 16, SUCCESS',
    );
    setActiveClientFailureSessionId(undefined);
  });

  it('keeps the sentence punctuation when the clause goes', () => {
    expect(hideCheckTargetNumbers('Hide check 12 vs DC 13. FAILURE')).toBe(
      'Hide check 12. FAILURE',
    );
    expect(hideCheckTargetNumbers('save of 9 against DC 13! Next.')).toBe('save of 9! Next.');
    expect(hideCheckTargetNumbers('vs DC 13. PASS')).toBe('PASS');
    expect(hideCheckTargetNumbers('DEX save 9. vs DC 13. PASS')).toBe('DEX save 9. PASS');
    expect(hideCheckTargetNumbers('  no clause  here ')).toBe('  no clause  here ');
  });
});

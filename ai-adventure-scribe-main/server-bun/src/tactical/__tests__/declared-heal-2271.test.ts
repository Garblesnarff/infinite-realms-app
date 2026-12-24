/**
 * #2271: a healing spell the player typed reaches the engine with the player's own target, whatever
 * the model wrote. The board and the prompt are the real ones (`buildTacticalPrompt`).
 */
import { describe, expect, test } from 'bun:test';

import { acceptWhateverWasEmitted } from '../accept-attack-dialects.js';
import { buildTacticalPrompt } from '../prompt.js';

import type { DMCombatAction, DMResponse } from '../../services/dm/dm-response-schema.js';
import type { MapEntity, TacticalMap } from '../types.js';

const at = (
  id: string,
  name: string,
  x: number,
  y: number,
  type: MapEntity['type'],
): MapEntity => ({
  id,
  name,
  x,
  y,
  size: 'medium',
  type,
  speedFeet: 30,
  movementRemaining: 30,
});

const ADDA = at('adda', 'Adda', 1, 1, 'pc');
const BRAM = at('bram-stone', 'Bram Stone', 2, 1, 'pc');
const MERCY = at('mercy', 'Mercy', 6, 1, 'pc');
const GOBLIN = at('goblin', 'Goblin', 1, 2, 'monster');

const promptFor = (entities: MapEntity[]): string => {
  const map: TacticalMap = {
    id: 'map',
    sessionId: 'session',
    width: 10,
    height: 10,
    round: 1,
    sceneDescription: 'test',
    cells: Array.from({ length: 10 }, () =>
      Array.from({ length: 10 }, () => ({
        terrain: 'floor' as const,
        blocksMovement: false,
        blocksSight: false,
        cover: 0 as const,
        elevation: 0,
      })),
    ),
    entities,
  };
  return `<tactical_context>\n${buildTacticalPrompt(map, 'adda')}\n</tactical_context>\n<immutable_game_state>{"isInCombat":true}</immutable_game_state>`;
};

/** What a model that did not listen writes: a swing at the goblin. */
const MODEL_SWING: DMCombatAction = {
  actor_id: 'adda',
  action_type: 'attack',
  target_ids: ['goblin'],
  weapon_id: 'mace',
  spell_id: null,
  slot_level: null,
  movement_feet: 0,
};

const reply = (combat_actions: DMCombatAction[]): DMResponse =>
  ({
    text: 'The light gathers.',
    combat_transition: 'none',
    narration_segments: [],
    roll_requests: [],
    combat_actions,
    map_actions: [],
    options: [],
    damage: null,
  }) as unknown as DMResponse;

const typed = (
  words: string,
  {
    party = [ADDA, BRAM],
    held = ['cure-wounds', 'healing-word'],
    actions = [MODEL_SWING],
  }: { party?: MapEntity[]; held?: string[]; actions?: DMCombatAction[] } = {},
) => acceptWhateverWasEmitted(reply(actions), promptFor([...party, GOBLIN]), true, words, held);

const heal = (spell_id: string, target_ids: string[], slot_level: number | null = null) => ({
  actor_id: 'adda',
  action_type: 'cast_spell',
  spell_id,
  slot_level,
  target_ids,
  weapon_id: null,
  movement_feet: 0,
});

describe('a typed healing spell (#2271)', () => {
  test.each([
    ['I cast Cure Wounds on Bram', heal('cure-wounds', ['bram-stone'])],
    ['I cast cure wounds on Bram Stone.', heal('cure-wounds', ['bram-stone'])],
    ['I kneel by Bram and cast cure wounds on him', heal('cure-wounds', ['bram-stone'])],
    ['I cast healing word on myself', heal('healing-word', ['adda'])],
    ['I heal myself', heal('cure-wounds', ['adda'])],
    ['I heal Bram!', heal('cure-wounds', ['bram-stone'])],
    ['I use a 2nd-level slot and cast Cure Wounds on Bram', heal('cure-wounds', ['bram-stone'], 2)],
    ['I cast Mass Healing Word', heal('mass-healing-word', ['adda', 'bram-stone'])],
  ])('%s', (words, action) => {
    const accepted = typed(words);
    expect(accepted.awaitingTarget).toBeFalsy();
    expect(accepted.response.combat_actions).toEqual([action as DMCombatAction]);
  });

  test('"I heal Mercy" at 25 feet takes Healing Word, because Cure Wounds is a touch', () => {
    expect(typed('I heal Mercy', { party: [ADDA, MERCY] }).response.combat_actions).toEqual([
      heal('healing-word', ['mercy']) as DMCombatAction,
    ]);
  });

  test('a hero alone needs no name, and with a companion the player is asked', () => {
    expect(typed('I cast Cure Wounds', { party: [ADDA] }).response.combat_actions).toEqual([
      heal('cure-wounds', ['adda']) as DMCombatAction,
    ]);
    const asked = typed('I cast Cure Wounds');
    expect(asked.awaitingTarget).toBe(true);
    expect(asked.response.text).toBe('Who do you heal?');
    expect(asked.response.combat_actions).toEqual([]);
  });

  test('an attack beside the spell stays, and the spell goes first', () => {
    const { response } = typed(
      'I cast Healing Word on Bram, then I attack the goblin with my mace',
    );
    expect(response.combat_actions.map((action) => [action.action_type, action.spell_id])).toEqual([
      ['cast_spell', 'healing-word'],
      ['attack', null],
    ]);
  });

  test("the model's own target and slot: the target is the player's, the slot is kept", () => {
    const model = heal('cure-wounds', ['goblin'], 3) as DMCombatAction;
    expect(
      typed('I cast Cure Wounds on Bram', { actions: [model] }).response.combat_actions,
    ).toEqual([heal('cure-wounds', ['bram-stone'], 3) as DMCombatAction]);
  });

  test.each([
    'I ask Mercy to cast Cure Wounds on Bram',
    'Should I cast Cure Wounds on Bram?',
    "I don't cast Cure Wounds",
    'If Bram falls, I cast Cure Wounds on him',
    'I drink a potion to heal myself',
    'I use Lay on Hands to heal Bram',
    'I tell Bram that the Cure Wounds scroll is in my bag',
    'I bathe in the healing light',
    'I step toward the heal-all plant',
    'I cast Cure Wounds [spell_id=cure-wounds, spell_level=level 1].',
    '',
    `I look at the ${'very '.repeat(500)}old wall`,
  ])('is not one: %.60s', (words) => {
    const accepted = typed(words, { actions: [] });
    expect(accepted.response.combat_actions.filter((action) => action.spell_id)).toEqual([]);
    expect(accepted.awaitingTarget).toBeFalsy();
  });

  test('"I heal myself" from a hero with no healing spell stays with the storyteller', () => {
    const accepted = typed('I heal myself', { held: [], actions: [] });
    expect(accepted.response.combat_actions).toEqual([]);
  });

  test('500 repeats of the words are read in under a second', () => {
    for (const words of [
      'I heal and cast cure and heal ',
      'on Bram, and his ',
      'I use my a slot ',
    ]) {
      const started = performance.now();
      typed(words.repeat(500));
      expect(performance.now() - started).toBeLessThan(1000);
    }
  });
});

const targetsOf = (action: DMCombatAction): string[] =>
  'target_ids' in action ? action.target_ids : [];

/** What a sentence does: "ask" (nobody is healed yet), "none" (left to the storyteller), or casts. */
const read = (words: string, party: MapEntity[], actions: DMCombatAction[] = [MODEL_SWING]) => {
  const { response, awaitingTarget } = typed(words, { party, actions });
  if (awaitingTarget) return 'ask';
  const casts = response.combat_actions.filter((action) => action.action_type === 'cast_spell');
  if (!casts.length) return 'none';
  return casts
    .map((action) =>
      [
        { 'cure-wounds': 'cure', 'healing-word': 'word', 'mass-healing-word': 'mass' }[
          action.spell_id ?? ''
        ] ?? action.spell_id,
        targetsOf(action).join('+'),
        ...(action.slot_level ? [`level ${action.slot_level}`] : []),
      ].join(' '),
    )
    .join(', ');
};

const ALONE = [ADDA];
const PAIR = [ADDA, BRAM];
const THREE = [ADDA, BRAM, MERCY];

/** The strategist's sentences of the first review stand first in each group, then ten more. */
const GROUPS: Array<{ group: string; rows: Array<[string, MapEntity[], string]> }> = [
  {
    group: '1. a name that is not on the board heals nobody else',
    rows: [
      ['I cast cure wounds on the guard', ALONE, 'ask'],
      ['I cast cure wounds on Mercy', ALONE, 'ask'],
      ['I heal the guard and attack the goblin', ALONE, 'ask'],
      ['I cast cure wounds on mercy', PAIR, 'ask'],
      ['On the guard I cast Cure Wounds', PAIR, 'ask'],
      ['I heal the wounded', PAIR, 'ask'],
      ["I heal Bram's brother", PAIR, 'ask'],
      ["I heal the guard's wounds", ALONE, 'ask'],
      ['Healing Word on the innkeeper!', ALONE, 'ask'],
      ['I heal Bram and the guard', PAIR, 'ask'],
      ['I cast cure wounds to help the guard', ALONE, 'ask'],
      ['I heal my horse', ALONE, 'ask'],
      ['I cast mass healing word on Bram and the guard', PAIR, 'ask'],
    ],
  },
  {
    group: '3. the spell and the level that the player names',
    rows: [
      ['healing word on me', PAIR, 'word adda'],
      ['I heal Bram with healing word', PAIR, 'word bram-stone'],
      ['I upcast healing word on Bram at level 3', PAIR, 'word bram-stone level 3'],
      ['I heal Bram using a third-level cure wounds', PAIR, 'cure bram-stone level 3'],
      ['I cast on Bram a healing word', PAIR, 'word bram-stone'],
      ['On Bram, I cast Healing Word', PAIR, 'word bram-stone'],
      ['I use my 2nd-level slot to cast Cure Wounds on Bram', PAIR, 'cure bram-stone level 2'],
      ['I cast a level two healing word on myself', PAIR, 'word adda level 2'],
      ['Cure Wounds, on Bram, at 4th level', PAIR, 'cure bram-stone level 4'],
      ['I use my bonus action to heal Bram with Healing Word', PAIR, 'word bram-stone'],
      ['I cast cure wounds on Bram, healing him', PAIR, 'cure bram-stone'],
      ['Adda casts healing word on Bram', PAIR, 'word bram-stone'],
      ['I heal Bram with prayer of healing', PAIR, 'none'],
      ['cure wounds!', ALONE, 'cure adda'],
      ['I cast a healing spell on Bram', PAIR, 'cure bram-stone'],
    ],
  },
  {
    group: '4. "my friend" is not the hero, and "my holy symbol" is nobody',
    rows: [
      ['I heal my friend', PAIR, 'cure bram-stone'],
      ['healing word on my ally', PAIR, 'word bram-stone'],
      ['Cure wounds on Bram with my holy symbol', PAIR, 'cure bram-stone'],
      ['I cast Healing Word on Bram as my bonus action', PAIR, 'word bram-stone'],
      ['I heal my friend', THREE, 'ask'],
      ['I heal my friend', ALONE, 'ask'],
      ['I heal my friend Mercy', PAIR, 'ask'],
      ['I heal my wounds', PAIR, 'cure adda'],
      ['I heal my own injured arm', PAIR, 'cure adda'],
      ['I look at Bram and heal his wounds', PAIR, 'cure bram-stone'],
      ["I heal Bram's wounds with my hands", PAIR, 'cure bram-stone'],
      ['I heal his wounds', THREE, 'ask'],
      ['I heal my dying companion', PAIR, 'cure bram-stone'],
      ['I cast mass healing word on my friends', THREE, 'mass bram-stone+mercy'],
      ['Bram, hold on! I cast cure wounds on you', THREE, 'cure bram-stone'],
      ['I stare at the goblin and heal him', PAIR, 'ask'],
    ],
  },
  {
    group: '6. a cry for help, a question, the past, a quote or a refusal casts nothing',
    rows: [
      ['Can someone heal me', PAIR, 'none'],
      ['I shout for Bram to heal me', PAIR, 'none'],
      ['I look for someone to heal me', PAIR, 'none'],
      ['Heal me!', PAIR, 'none'],
      ['Mercy, heal Bram!', THREE, 'none'],
      ['I do not heal him', PAIR, 'none'],
      ["I won't cast cure wounds on Bram", PAIR, 'none'],
      ['I healed Bram', PAIR, 'none'],
      ['I cast cure wounds on Bram last round', PAIR, 'none'],
      ['Do I heal Bram?', PAIR, 'none'],
      ['I heal Bram, right?', PAIR, 'none'],
      ['"I cast cure wounds on Bram," lies the goblin', PAIR, 'none'],
      ['I yell "Healing word on Bram!"', PAIR, 'none'],
      ['When Bram falls, I cast cure wounds on him', PAIR, 'none'],
      ['I turn to Bram to heal me', PAIR, 'none'],
      ['I want Mercy to cast cure wounds on Bram', THREE, 'none'],
      ['Cure Wounds is a good spell', PAIR, 'none'],
      ['I patch up Bram with a bandage', PAIR, 'none'],
      ['I wonder who can heal Bram', PAIR, 'none'],
      ['Bram heals himself', PAIR, 'none'],
      ['I ask Bram to step back and heal myself', PAIR, 'none'],
      ['I tell Mercy to step up and heal Bram', THREE, 'none'],
      ["I'd heal Bram", PAIR, 'none'],
      ['I can heal Bram', PAIR, 'none'],
      ['I will heal Bram next turn', PAIR, 'none'],
      ['I cast Cure Wounds from the scroll on Bram', PAIR, 'none'],
    ],
  },
];

for (const { group, rows } of GROUPS) {
  describe(`typed heals (#2276 review), ${group}`, () => {
    test.each(rows)('%s', (words, party, expected) => {
      // The model's own swing never replaces the answer, and its own cast never adds one.
      expect(read(words, party)).toBe(expected);
    });
  });
}

describe('typed heals (#2276 review), 2. an attack in the same sentence stays', () => {
  test.each<[string, string[]]>([
    ['I attack the goblin and cast healing word on Bram', ['word', 'attack']],
    ['I heal myself and attack the goblin', ['word', 'attack']],
    ['I attack the goblin with my mace and heal Bram', ['word', 'attack']],
    ['I cast healing word on Bram and I attack the goblin', ['word', 'attack']],
    ['I strike the goblin, then heal myself', ['word', 'attack']],
    ['I cast healing word on Bram, swing my mace at the goblin', ['word', 'attack']],
    ['Healing word on Bram and smash the goblin', ['word', 'attack']],
    ['I attack the goblin. I cast healing word on Bram.', ['word', 'attack']],
    ['I heal Bram with healing word but attack the goblin', ['word', 'attack']],
    ['I kneel by Bram, heal him and stab the goblin', ['word', 'attack']],
    // Both need the Action: the player's order decides which one the engine does.
    ['I attack the goblin and cast cure wounds on Bram', ['attack', 'cure']],
    ['I cast cure wounds on Bram and attack the goblin', ['cure', 'attack']],
    ['I heal Bram while attacking the goblin', ['word', 'attack']],
    ['I would heal Bram but I attack the goblin', ['attack']],
    ['I cast healing word on Bram and step back', ['word']],
    ['I cast healing word on Bram and cast sacred flame at the goblin', ['word', 'sacred-flame']],
  ])('%s', (words, expected) => {
    const { response, awaitingTarget } = typed(words);
    expect(awaitingTarget).toBeFalsy();
    expect(
      response.combat_actions.map((action) =>
        action.action_type === 'attack'
          ? 'attack'
          : ({ 'cure-wounds': 'cure', 'healing-word': 'word' }[action.spell_id ?? ''] ??
            action.spell_id),
      ),
    ).toEqual(expected);
    for (const action of response.combat_actions) {
      const isHeal = ['cure-wounds', 'healing-word'].includes(action.spell_id ?? '');
      if (!isHeal) expect(targetsOf(action)).toEqual(['goblin']);
      else expect(targetsOf(action)).not.toContain('goblin');
    }
  });
});

describe('a healing cast that only the model declares (#2276 review)', () => {
  const model = heal('cure-wounds', ['adda'], 1) as DMCombatAction;

  test.each(['Can someone heal me', 'I shout for Bram to heal me', 'I patch up Bram'])(
    '%s: the player is asked, and nothing is cast',
    (words) => {
      const { response, awaitingTarget } = typed(words, { actions: [model] });
      expect(awaitingTarget).toBe(true);
      expect(response.combat_actions).toEqual([]);
      expect(response.text).toBe('If you cast a healing spell, say which one and who it is for.');
    },
  );

  test('beside the attack the player typed, it is dropped', () => {
    const { response } = typed('I attack the goblin', { actions: [MODEL_SWING, model] });
    expect(response.combat_actions.map((action) => action.action_type)).toEqual(['attack']);
  });
});

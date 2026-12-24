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
    ['I kneel by Bram and cast cure wounds on Bram', heal('cure-wounds', ['bram-stone'])],
    ['I cast healing word on myself', heal('healing-word', ['adda'])],
    ['I heal myself', heal('cure-wounds', ['adda'])],
    ['I heal Bram!', heal('cure-wounds', ['bram-stone'])],
    ['I use a 2nd-level slot to cast Cure Wounds on Bram', heal('cure-wounds', ['bram-stone'], 2)],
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

  test("the target and the level are the player's, whatever the model wrote", () => {
    const model = heal('cure-wounds', ['goblin'], 3) as DMCombatAction;
    expect(
      typed('I cast Cure Wounds on Bram', { actions: [model] }).response.combat_actions,
    ).toEqual([heal('cure-wounds', ['bram-stone']) as DMCombatAction]);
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

const ALONE = [ADDA];
const PAIR = [ADDA, BRAM];
const THREE = [ADDA, BRAM, MERCY];

const SHORT: Record<string, string> = {
  'cure-wounds': 'cure',
  'healing-word': 'word',
  'mass-healing-word': 'mass',
};

/** What a sentence does: "ask" (nothing is cast), or the hero's actions in their order. */
const read = (words: string, party: MapEntity[], actions: DMCombatAction[] = [MODEL_SWING]) => {
  const { response, awaitingTarget } = typed(words, { party, actions });
  if (awaitingTarget) {
    expect(response.combat_actions).toEqual([]);
    return 'ask';
  }
  return response.combat_actions
    .map((action) =>
      [
        action.action_type === 'attack'
          ? 'attack'
          : (SHORT[action.spell_id ?? ''] ?? action.spell_id),
        targetsOf(action).join('+'),
        ...(action.slot_level ? [`level ${action.slot_level}`] : []),
      ].join(' '),
    )
    .join(', ');
};

/**
 * The rule (#2276 review): a spell is cast only when the small form explains every word. Each
 * sentence casts (spell, target, level), asks, or is not a heal and stays with the storyteller.
 */
const SENTENCES: Array<{ group: string; rows: Array<[string, MapEntity[], string]> }> = [
  {
    group: 'a name, a pronoun or a friend that is not one name on the board',
    rows: [
      ['I cast cure wounds on the guard', ALONE, 'ask'],
      ['I cast cure wounds on Mercy', ALONE, 'ask'],
      ['I heal the guard and attack the goblin', ALONE, 'ask'],
      ['Healing Word on the innkeeper!', ALONE, 'ask'],
      ['I heal my horse', ALONE, 'ask'],
      ['I cast cure wounds to help the guard', ALONE, 'ask'],
      ['I cast cure wounds on mercy', PAIR, 'ask'],
      ['On the guard I cast Cure Wounds', PAIR, 'ask'],
      ['I heal the wounded', PAIR, 'ask'],
      ["I heal Bram's brother", PAIR, 'ask'],
      ['I heal Bram and the guard', PAIR, 'ask'],
      ['I cast mass healing word on Bram and the guard', PAIR, 'ask'],
      ['I heal my friend', PAIR, 'ask'],
      ['I heal my friend Mercy', PAIR, 'ask'],
      ['healing word on my ally', PAIR, 'ask'],
      ['I heal my wounds', PAIR, 'ask'],
      ['I heal the', PAIR, 'ask'],
      ['I look at Bram and heal his wounds', PAIR, 'ask'],
      ['I kneel by Bram and cast cure wounds on him', PAIR, 'ask'],
      ['I stare at the goblin and heal him', PAIR, 'ask'],
      ['I heal him', THREE, 'ask'],
    ],
  },
  {
    group: 'the spell, the level and the action that the player names',
    rows: [
      ['I cast healing word on Bram', PAIR, 'word bram-stone'],
      ['healing word on Bram', PAIR, 'word bram-stone'],
      ['healing word on me', PAIR, 'word adda'],
      ['I cast healing word on Adda', PAIR, 'word adda'],
      ["I'll cast healing word on Bram Stone", PAIR, 'word bram-stone'],
      ['I heal Bram with healing word', PAIR, 'word bram-stone'],
      ['I upcast healing word on Bram at level 3', PAIR, 'word bram-stone level 3'],
      ['I cast cure wounds on Bram, level 3', PAIR, 'cure bram-stone level 3'],
      ['I cast a 2nd-level cure wounds on Bram', PAIR, 'cure bram-stone level 2'],
      ['I cast cure wounds on Bram with a 2nd-level slot', PAIR, 'cure bram-stone level 2'],
      ['Cure Wounds, on Bram, at 4th level', PAIR, 'cure bram-stone level 4'],
      ['I heal Bram using a third-level cure wounds', PAIR, 'cure bram-stone level 3'],
      ['I use my 2nd-level slot to cast Cure Wounds on Bram', PAIR, 'cure bram-stone level 2'],
      ['I use my bonus action to heal Bram with Healing Word', PAIR, 'word bram-stone'],
      ['I cast Healing Word on Bram as my bonus action', PAIR, 'word bram-stone'],
      ['Bonus action: healing word on Bram', PAIR, 'word bram-stone'],
      ['As my bonus action, I cast healing word on Bram', PAIR, 'word bram-stone'],
      ['As my bonus action I heal Bram', PAIR, 'word bram-stone'],
      ['With my action I heal Bram', PAIR, 'cure bram-stone'],
      ['I cast mass healing word', PAIR, 'mass adda+bram-stone'],
      ['I cast mass healing word on Bram', PAIR, 'mass bram-stone'],
      ['cure wounds!', ALONE, 'cure adda'],
      ['Then I heal Bram', THREE, 'cure bram-stone'],
      ['I move to Bram and heal Bram', PAIR, 'cure bram-stone'],
      ['I step back and cast healing word on myself', PAIR, 'word adda'],
      ['As my bonus action I cast cure wounds on Bram', PAIR, 'ask'],
      ['With my action I cast healing word on Bram', PAIR, 'ask'],
      ['I cast cure wounds on Bram at level 2 at level 3', PAIR, 'ask'],
      ['I save my 3rd-level slot, and cast cure wounds on Bram', PAIR, 'ask'],
      ['I cast healing word on Bram (level 3)', PAIR, 'ask'],
    ],
  },
  {
    group: 'one word that the form does not know',
    rows: [
      ['I heal Bram with my last healing word', PAIR, 'ask'],
      ['I heal Bram with channel divinity', PAIR, 'ask'],
      ['I heal Bram with prayer of healing', PAIR, 'ask'],
      ['I heal Bram with Lay on Hands', PAIR, 'ask'],
      ['I cast Cure Wounds from the scroll on Bram', PAIR, 'ask'],
      ['I cast a healing spell on Bram', PAIR, 'ask'],
      ['Cure wounds on Bram with my holy symbol', PAIR, 'ask'],
      ['I quickly cast healing word on Bram', PAIR, 'ask'],
      ['I run to the door and heal Bram', PAIR, 'ask'],
      ['I cast healing word on Bram and hope for the best', PAIR, 'ask'],
      ['I cast cure wounds on Bram last round', PAIR, 'ask'],
      ['I will heal Bram next turn', PAIR, 'ask'],
      ['When Bram falls, I cast cure wounds on Bram', PAIR, 'ask'],
      ['I heal Bram, not the goblin', PAIR, 'ask'],
      ['I heal Bram. No wait, I attack instead', PAIR, 'ask'],
      ['I heal Bram. Actually, never mind', PAIR, 'ask'],
      ['I cast healing word on Bram and cast healing word on myself', PAIR, 'ask'],
    ],
  },
  {
    group: 'an order, a cry for help, a question, the past, a quote or a refusal',
    rows: [
      ['Mercy, heal Bram!', THREE, 'not a heal'],
      ['mercy, cast healing word on bram', THREE, 'not a heal'],
      ['hey Mercy, heal Bram', THREE, 'not a heal'],
      ['Mercy! Cast healing word on Bram', THREE, 'not a heal'],
      ['I tell Mercy to heal Bram', THREE, 'not a heal'],
      ['I want Mercy to cast cure wounds on Bram', THREE, 'not a heal'],
      ['I tell Mercy, heal Bram', THREE, 'ask'],
      ['I tell Mercy to step up and heal Bram', THREE, 'ask'],
      ['heal Bram, Mercy', THREE, 'ask'],
      ['Please heal me Bram', PAIR, 'not a heal'],
      ['Can someone heal me', PAIR, 'not a heal'],
      ['I shout for Bram to heal me', PAIR, 'not a heal'],
      ['I look for someone to heal me', PAIR, 'not a heal'],
      ['I turn to Bram to heal me', PAIR, 'not a heal'],
      ['Heal me!', PAIR, 'not a heal'],
      ['I do not heal him', PAIR, 'not a heal'],
      ["I won't cast cure wounds on Bram", PAIR, 'not a heal'],
      ['I healed Bram', PAIR, 'not a heal'],
      ['Do I heal Bram?', PAIR, 'not a heal'],
      ['I heal Bram, right?', PAIR, 'not a heal'],
      ['"I cast cure wounds on Bram," lies the goblin', PAIR, 'not a heal'],
      ['I yell "Healing word on Bram!"', PAIR, 'not a heal'],
      ["The goblin says: 'I am hurt. I cast cure wounds on Bram.'", PAIR, 'not a heal'],
      ['If Bram falls, I cast cure wounds on Bram', PAIR, 'not a heal'],
      ['I can heal Bram', PAIR, 'not a heal'],
      ["I'd heal Bram", PAIR, 'not a heal'],
      ['Bram heals himself', PAIR, 'not a heal'],
      ['I patch up Bram with a bandage', PAIR, 'not a heal'],
    ],
  },
  {
    group: 'an attack beside the spell stays',
    rows: [
      [
        'I cast healing word on Bram and use my action to attack the goblin',
        PAIR,
        'word bram-stone, attack goblin',
      ],
      [
        'As my bonus action I heal Bram and with my action I hit the goblin',
        PAIR,
        'word bram-stone, attack goblin',
      ],
      ['I attack the goblin and cast healing word on Bram', PAIR, 'word bram-stone, attack goblin'],
      ['I heal myself and attack the goblin', PAIR, 'word adda, attack goblin'],
      ['I attack the goblin with my mace and heal Bram', PAIR, 'word bram-stone, attack goblin'],
      [
        'I cast healing word on Bram and I attack the goblin',
        PAIR,
        'word bram-stone, attack goblin',
      ],
      ['I strike the goblin, then heal myself', PAIR, 'word adda, attack goblin'],
      [
        'I cast healing word on Bram, swing my mace at the goblin',
        PAIR,
        'word bram-stone, attack goblin',
      ],
      ['Healing word on Bram and smash the goblin', PAIR, 'word bram-stone, attack goblin'],
      ['I attack the goblin. I cast healing word on Bram.', PAIR, 'word bram-stone, attack goblin'],
      [
        'I heal Bram with healing word but attack the goblin',
        PAIR,
        'word bram-stone, attack goblin',
      ],
      ['I kneel by Bram, heal Bram and stab the goblin', PAIR, 'word bram-stone, attack goblin'],
      ['I heal Bram while attacking the goblin', PAIR, 'word bram-stone, attack goblin'],
      [
        'I cast healing word on Bram. My mace crushes the goblin.',
        PAIR,
        'word bram-stone, attack goblin',
      ],
      [
        'I cast healing word on Bram and cast sacred flame at the goblin',
        PAIR,
        'word bram-stone, sacred-flame goblin',
      ],
      [
        'I heal Bram, then with my action I cast sacred flame at the goblin',
        PAIR,
        'word bram-stone, sacred-flame goblin',
      ],
      ['I attack the goblin and cast cure wounds on Bram', PAIR, 'attack goblin, cure bram-stone'],
      ['I cast cure wounds on Bram and attack the goblin', PAIR, 'cure bram-stone, attack goblin'],
      ['I cast cure wounds on Bram and use my action to attack the goblin', PAIR, 'ask'],
      ['I attack the goblin after I heal Bram', PAIR, 'ask'],
      ["I don't attack the goblin, I heal Bram", PAIR, 'ask'],
      ['I would heal Bram but I attack the goblin', PAIR, 'attack goblin'],
      ['I attack the goblin while Mercy heals me', PAIR, 'attack goblin'],
    ],
  },
];

for (const { group, rows } of SENTENCES) {
  describe(`typed heals (#2276 review): ${group}`, () => {
    test.each(rows)('%s', (words, party, expected) => {
      // The model's own swing never replaces the answer. Without a heal it is the model's turn.
      expect(read(words, party)).toBe(expected === 'not a heal' ? 'attack goblin' : expected);
      if (expected === 'not a heal') expect(read(words, party, [])).toBe('');
    });
  });
}

describe('typed heals (#2276 review): words around the spell', () => {
  const words = 'I cast healing word on Bram. Stay with me!';

  test('another sentence does not stop the cast', () => {
    expect(read(words, PAIR, [])).toBe('word bram-stone');
  });

  test('an attack that the model reads in it is asked about, not dropped', () => {
    expect(read(words, PAIR)).toBe('ask');
  });

  test('"I heal Bram" beside an attack, from a hero who knows only Cure Wounds, asks', () => {
    const { awaitingTarget } = typed('I heal Bram and attack the goblin', {
      held: ['cure-wounds'],
    });
    expect(awaitingTarget).toBe(true);
  });

  test('the question shows words that are read', () => {
    const { response } = typed('I heal my friend');
    expect(response.text).toBe(
      'Which healing spell do you cast, and on whom? For example: "I cast Cure Wounds on Bram Stone."',
    );
    expect(read('I cast Cure Wounds on Bram Stone.', PAIR)).toBe('cure bram-stone');
  });
});

describe('a healing cast that only the model declares (#2276 review)', () => {
  const HOW =
    'Which healing spell do you cast, and on whom? For example: "I cast Cure Wounds on Bram Stone."';

  test.each([
    ['adda', 'cure-wounds'],
    ['adda', 'Cure Wounds'],
    ['adda', 'cure_wounds'],
    ['Adda', 'cure-wounds'],
    ['ADDA', 'Healing Word'],
    ['the hero', 'cure-wounds'],
  ])('actor "%s" with "%s": the player is asked, and nothing is cast', (actor_id, spell_id) => {
    const model = { ...heal(spell_id, ['adda'], 1), actor_id } as DMCombatAction;
    for (const words of [
      'Can someone heal me',
      'I shout for Bram to heal me',
      'I patch up Bram',
      'Mercy, heal Bram',
    ]) {
      const { response, awaitingTarget } = typed(words, { actions: [model] });
      expect(awaitingTarget).toBe(true);
      expect(response.combat_actions).toEqual([]);
      expect(response.text).toBe(HOW);
    }
    // Beside the attack the player typed, it is dropped.
    expect(read('I attack the goblin', PAIR, [MODEL_SWING, model])).toBe('attack goblin');
  });

  test("a companion's own healing spell is not the hero's", () => {
    const model = { ...heal('Cure Wounds', ['adda'], 1), actor_id: 'Bram' } as DMCombatAction;
    expect(typed('Can someone heal me', { actions: [model] }).response.combat_actions).toEqual([
      model,
    ]);
  });
});

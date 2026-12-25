/**
 * #63: a voice says the story only. Each reply goes through the real steps between the DM and
 * the voice: the server's clean-up and segment split, then the client's VoiceDirector.
 */
import { describe, expect, it, vi } from 'vitest';

import { deriveNarrationSegments } from '../../../../server-bun/src/services/dm/narration-segment-derivation';
import { normalizeReplyNarration } from '../../../../server-bun/src/services/dm/narration-text';
import { DM_OPTIONS_RELOAD } from '../../../../shared/test-fixtures/dm-options-reload';
import { HANDOUT_JOURNAL_WIRE } from '../../../../shared/test-fixtures/handout-journal-entries';
import { ONESHOT_ENDING_ENVELOPE } from '../../../../shared/test-fixtures/oneshot-ending-reply';

import type { NarrationSegment } from '@/hooks/use-ai-response';

import { convertNarrationToAISegments } from '@/features/game-session/components/audio/voice-utils';
import { VoiceDirector } from '@/services/voice-director';
import { extractNarrativeContent } from '@/utils/parseMessageOptions';

vi.mock('@/lib/logger', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { default: logger, logger };
});

const spoken = (segments: NarrationSegment[]): string[] =>
  VoiceDirector.processAISegments(
    VoiceDirector.validateAISegments(convertNarrationToAISegments(segments)),
  ).map((segment) => segment.text);

/** A reply that has just arrived, with its segments. */
function live(raw: string): string {
  const envelope: Record<string, unknown> = { text: raw, options: [] };
  normalizeReplyNarration(envelope);
  return spoken(
    deriveNarrationSegments(envelope.text as string) as unknown as NarrationSegment[],
  ).join(' ');
}
/** A saved reply with no segments: Listen reads its text. */
const saved = (raw: string): string =>
  spoken([{ type: 'dm', text: extractNarrativeContent(raw) } as NarrationSegment]).join(' ');

const CHOICES = DM_OPTIONS_RELOAD.context.actionOptions.join('\n');
const HANDOUT = HANDOUT_JOURNAL_WIRE[1]!.body;

describe('a voice leaves the rules out', () => {
  it.each([
    [
      'engine line',
      '⚙️ Engine: The Apprentice rolled 7 + 1 = 8 vs AC 14 — MISS\n\nYour fist glances off brass.',
      'Your fist glances off brass.',
    ],
    ['choices', `${DM_OPTIONS_RELOAD.message}\n\n${CHOICES}`, DM_OPTIONS_RELOAD.message],
    [
      'choices with a bold letter',
      'The hall is still.\n\n**A.** **Search the hall**, slowly.\n**B.** **Go up**, now.',
      'The hall is still.',
    ],
    [
      'choices with a quote in them',
      'The guard bars the way.\n\nA. **Bluff**, and say "I am expected."\nB. **Draw your blade**. Rush him.',
      'The guard bars the way.',
    ],
    [
      'numbered choices',
      'The road forks.\n\n1. **Take the left path**, into the pines.\n2. **Take the right path**, along the river.',
      'The road forks.',
    ],
    [
      'choices inside a paragraph',
      'You weigh your options: A. Race for the hollow. B. Hide among the roots. Then you decide.',
      'You weigh your options. Then you decide.',
    ],
    [
      'a bare options label',
      'The prince studies you. options: A. Give the password. B. Refuse and run.',
      'The prince studies you.',
    ],
    [
      'roll request block',
      'The lock clicks.\n```ROLL_REQUESTS_V1\n{"rolls":[{"type":"check","formula":"1d20+4","dc":14}]}\n```',
      'The lock clicks.',
    ],
    [
      'check with a DC',
      'Dust lies thick on the desk. Make an Investigation check (1d20+4, DC 14).',
      'Dust lies thick on the desk.',
    ],
    [
      'ability roll',
      'The contender rushes you across the sawdust floor. Roll Strength to hold your ground.',
      'The contender rushes you across the sawdust floor.',
    ],
    ['initiative', 'The goblins fan out. Roll for initiative.', 'The goblins fan out.'],
    [
      'verdict that the server wrote',
      'The Stealth check to climb the shaft unheard failed (7 vs DC 14). The guards look up.',
      'The Stealth check to climb the shaft unheard failed. The guards look up.',
    ],
    [
      'check result',
      'Persuasion: 21 (nat 20+1) vs. DC 15 — success. The goblin lowers its spear.',
      'The goblin lowers its spear.',
    ],
    [
      'dice result with story after it',
      'You rolled a 17 on the d20 and your blade bites deep.',
      'Your blade bites deep.',
    ],
    [
      'HP and AC in brackets',
      'The guard squares up (AC 16, HP 11). His spear dips.',
      'The guard squares up. His spear dips.',
    ],
    ['hit points', 'The goblin is at 3 hit points. It snarls.', 'It snarls.'],
    ['HP after story', 'The brute grins, and he is at 3 HP.', 'The brute grins.'],
    [
      'damage amount',
      'Loose stones clatter down the shaft, and you take 2 damage from the fall.',
      'Loose stones clatter down the shaft, and you take damage from the fall.',
    ],
    ['image prompt', 'The gate opens.\nVISUAL PROMPT: a gate, oil painting', 'The gate opens.'],
    [
      'rule text',
      'You steady your breath. You can use a bonus action to regain hit points equal to 1d10 + your fighter level.',
      'You steady your breath.',
    ],
    [
      'condition',
      'The ledge is wet. If you fail the DC 15 save, you fall.',
      'The ledge is wet. If you fail the save, you fall.',
    ],
  ])('%s', (_name, raw, story) => {
    expect(live(raw)).toBe(story);
    expect(saved(raw)).toBe(story);
  });

  it('drops the tracker line of an old saved reply', () => {
    expect(saved('The sun breaks over the wall. [HP 18/?] [Clock 0/6] [Scene: The Garden]')).toBe(
      'The sun breaks over the wall.',
    );
  });
});

describe('a voice keeps the story', () => {
  it.each([
    'Three goblins crouch ten feet down. The sign reads 6" tall. It is 7 leagues to Bree.',
    'You have 2 torches with 30 feet of rope. At 3 the bell rings. Water damage stains 3 walls.',
    'Make camp here. Roll the barrel aside. Give me an hour. Make a check of the stores.',
    'Give me strength! You roll history back. Roll with the blow! Cell D4 stands open.',
    'The page is signed A. Vane and B. Harrow. You settle on Plan A. Then you go.',
    'J. Harrow waits by the door (old, 7 feet tall).',
    '"I rolled a 17 on the d20," says the gambler. "Pay 12 gold."',
    `The Floor Steward hands you a slip: "${HANDOUT}"`,
    ONESHOT_ENDING_ENVELOPE.text,
  ])('%s', (text) => {
    expect(live(text)).toBe(text);
    expect(saved(text)).toBe(text);
  });

  it('a list that belongs to the story', () => {
    const rules =
      'The notice lists the rules of the house:\n1. No blades past the bar.\n2. Pay before you drink.';
    const ledger = 'The ledger holds two names:\n- Osric Vane\n- Mara Vell';
    expect(live(rules)).toBe(rules.replace(/\n/g, ' '));
    expect(live(ledger)).toBe(ledger.replace(/\n/g, ' '));
  });

  it("a character's own words, with the character's voice", () => {
    expect(
      spoken([
        { type: 'dm', text: 'The gambler grins. Roll for initiative. ' },
        { type: 'character', character: 'Remy', text: '"I rolled a 17 on the d20."' },
      ] as NarrationSegment[]),
    ).toEqual(['The gambler grins.', '"I rolled a 17 on the d20."']);
  });
});

describe('a sentence of the story with a rules word in it', () => {
  it.each([
    'You think the door is safe, but your Investigation check says otherwise.',
    'Your Stealth check fails, and the guard turns toward the sound.',
    'The guard has sworn to save the village, and he will not move.',
    "The saving throw is in fate's hands now, the old gambler whispers.",
    'The dragon has 200 hit points and a temper to match.',
    'You are safe until the Wisdom save at dawn.',
    'The spell needs a spell slot, yet the staff glows on its own.',
    'As a bonus action, you kick the stool under his feet.',
    'Your bonus action spent, you can only watch the rope burn.',
    'The armor class of heroes is long gone, the bard sings.',
    'The initiative is yours, and the bandits know it.',
    'You take the initiative and leap from the balcony.',
    'The attack comes at dawn, with 40 riders and no warning.',
    'An attack roll of thunder shakes the shutters.',
    'Damage to the hull is worse than you feared: 3 planks are gone.',
    'You have 5 hit points left and no potion.',
    'The healer counts your heartbeats and saves you a seat by the fire.',
    'Your Athletics carries you over the wall; the dogs miss you by an inch.',
    "History check or not, you know that crest: it is your father's.",
    'You make the Dexterity save, and the fire rolls past your cloak.',
    'The floor gives way; make a Dexterity saving throw as you slide toward the pit.',
    'Roll a Strength check to hold the gate while Mira drops the bar.',
    'On a natural 20 the crowd still tells the story of that throw.',
    'The die shows 3, and the gambler sweeps your coins away.',
    'He rolls 2 barrels down the ramp and scatters the guards.',
    'The cart rolls 17 feet and stops against the well.',
    'She rolls a cigarette and waits for your answer.',
    'The nature of the check on your papers is routine, the clerk says.',
    'Your insight saves her life, though she never learns it.',
    'You must save your strength, because the climb is long.',
    'The creature can regrow a limb, equal to any you cut.',
    'You may make an attack, Reeves says, but not before the bell.',
    'Your Persuasion works better than you hoped: the baron pours you a drink.',
    'Her Medicine check comes too late for the old man.',
    'You fail the save, and the world goes grey at the edges.',
    'Even at 1 hit point you do not let go of the rope.',
  ])('is spoken as it is: %s', (text) => {
    expect(live(`The torch gutters. ${text}`)).toBe(`The torch gutters. ${text}`);
  });

  it.each([
    [
      'The goblin drops to 0 hit points and collapses against the wall.',
      'The goblin drops and collapses against the wall.',
    ],
    [
      'Your Perception check of 18 reveals a tripwire across the stair.',
      'Your Perception check reveals a tripwire across the stair.',
    ],
    [
      'You roll a 17 as the ground shakes, and the bridge holds.',
      'You roll as the ground shakes, and the bridge holds.',
    ],
    [
      'You rolled a 17, but the blade glances off his shoulder plate.',
      'The blade glances off his shoulder plate.',
    ],
    [
      'With 3 hit points left, the captain still will not kneel.',
      'The captain still will not kneel.',
    ],
    [
      'The poison burns you for 6 damage until you drink the antidote.',
      'The poison burns you until you drink the antidote.',
    ],
    [
      'His AC of 16 turns your blade aside with a shriek of metal.',
      'His AC turns your blade aside with a shriek of metal.',
    ],
    [
      'Your 17 beats the DC of 15, and the lock springs open.',
      'Your 17 beats the DC, and the lock springs open.',
    ],
    [
      'You beat the DC 15 lock with a hairpin and a prayer.',
      'You beat the lock with a hairpin and a prayer.',
    ],
    [
      'The wound deals 4 necrotic damage, and black veins crawl up your arm.',
      'The wound deals necrotic damage, and black veins crawl up your arm.',
    ],
    [
      'Mira regains 5 hit points and opens her eyes.',
      'Mira regains hit points and opens her eyes.',
    ],
    [
      'You heal for 7 hit points, though the scar will stay.',
      'You heal, though the scar will stay.',
    ],
    [
      'The potion restores 9 hit points, and warmth floods your chest.',
      'The potion restores hit points, and warmth floods your chest.',
    ],
    ['The troll is at 12 HP and still grinning.', 'The troll is still grinning.'],
    ['The troll, now at 12 HP, still blocks the bridge.', 'The troll still blocks the bridge.'],
    [
      'A Religion check of 9 tells you nothing, unless the cracked bell means something.',
      'A Religion check tells you nothing, unless the cracked bell means something.',
    ],
    [
      'Make a Constitution saving throw, DC 12, or the venom takes hold.',
      'Make a Constitution saving throw, or the venom takes hold.',
    ],
    [
      'The 20 on the d20 gleams, and the whole tavern roars.',
      'The 20 gleams, and the whole tavern roars.',
    ],
    [
      'You gain 50 XP for the rescue, and the miller weeps with thanks.',
      'You gain XP for the rescue, and the miller weeps with thanks.',
    ],
    [
      'The chest is worth 250 gold, and its lock has a DC of 18.',
      'The chest is worth 250 gold, and its lock has a DC.',
    ],
    [
      'Lightning strikes for 2d6 damage and splits the old oak in two.',
      'Lightning strikes for damage and splits the old oak in two.',
    ],
    [
      'The blast deals 8d6 fire damage, yet the statue does not even smoke.',
      'The blast deals fire damage, yet the statue does not even smoke.',
    ],
    [
      'You fall 20 feet, take 7 bludgeoning damage, and land beside a skeleton.',
      'You fall 20 feet, take bludgeoning damage, and land beside a skeleton.',
    ],
    [
      'The wolf takes 3 damage and yelps; its pack answers from the trees.',
      'The wolf takes damage and yelps; its pack answers from the trees.',
    ],
    ['With a 17 against AC 14, you strike true.', 'You strike true.'],
  ])('loses only its numbers: %s', (text, words) => {
    expect(live(`The torch gutters. ${text}`)).toBe(`The torch gutters. ${words}`);
  });
});

describe('a sentence that is only rules', () => {
  it.each([
    ['I need a Perception check.', 'I need a Perception check.'],
    ['Can you make a Dexterity saving throw?', 'Can you make a Dexterity saving throw?'],
    [
      'That outcome is not decided yet — the roll still has to be made.',
      'That outcome is not decided yet — the roll still has to be made.',
    ],
    ['Give me a DC 14 Insight check to read him.', 'Give me an Insight check to read him.'],
    ['Roll 1d20+5.', 'Roll the dice.'],
    ['Roll 1d20 for Investigation.', 'Roll for Investigation.'],
    // A result is nothing without its number.
    ['You rolled a 17.', 'You rolled a 17.'],
    ['Your total is 17.', 'Your total is 17.'],
    ['Armor Class: 16', 'Armor Class: 16'],
    ['The goblin is at 3 hit points.', 'The goblin is at 3 hit points.'],
  ])('is not spoken beside the story, and is spoken when it stands alone: %s', (raw, alone) => {
    expect(live(`The torch gutters. ${raw}`)).toBe('The torch gutters.');
    expect(live(raw)).toBe(alone);
  });
});

describe('choices in other forms', () => {
  it.each([
    'The road forks.\nA) Go left.\nB) Go right.',
    'The road forks.\n1) Take the left path.\n2) Take the right path.',
    'The road forks.\n- **Left**, into the pines.\n- **Right**, along the river.',
  ])('%s', (raw) => {
    expect(live(raw)).toBe('The road forks.');
  });

  it('takes a plain dash list for choices only after a question', () => {
    expect(live('What do you do?\n- Fight\n- Flee')).toBe('What do you do?');
  });
});

describe('the read-along mark (#63)', () => {
  it('keeps the place and the words of the line on the screen', async () => {
    const shown = [
      { type: 'dm', text: 'Roll for initiative. ' },
      { type: 'dm', text: 'The goblin drops to 0 hit points and lies still.' },
      { type: 'dm', text: 'Dust settles.' },
    ] as NarrationSegment[];
    const cast = await VoiceDirector.castAISegments(
      VoiceDirector.validateAISegments(convertNarrationToAISegments(shown)),
      'session-1',
    );
    const clips = VoiceDirector.processAISegments(cast);

    expect(clips.map((clip) => clip.text)).toEqual([
      'The goblin drops and lies still.',
      'Dust settles.',
    ]);
    expect(clips.map((clip) => clip.source)).toEqual([
      { index: 1, text: shown[1]!.text },
      { index: 2, text: shown[2]!.text },
    ]);
  });
});

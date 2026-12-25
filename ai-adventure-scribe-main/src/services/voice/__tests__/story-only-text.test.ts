/**
 * #63: a voice says all but a short closed list. Each reply goes through the real steps between the DM and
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
import { extractNarrativeContent, parseMessageOptions } from '@/utils/parseMessageOptions';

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

describe('a voice leaves out a short closed list', () => {
  it.each([
    [
      'engine line',
      '⚙️ Engine: The Apprentice rolled 7 + 1 = 8 vs AC 14 — MISS\n\nYour fist glances off brass.',
      'Your fist glances off brass.',
    ],
    ['last choices', `${DM_OPTIONS_RELOAD.message}\n\n${CHOICES}`, DM_OPTIONS_RELOAD.message],
    [
      'last choices with a bold letter',
      'The hall is still.\n\n**A.** **Search the hall**, slowly.\n\n**B.** **Go up**, now.',
      'The hall is still.',
    ],
    [
      'last choices with a quote in them',
      'The guard bars the way.\n\nA. **Bluff**, and say "I am expected."\nB. **Draw your blade**. Rush him.',
      'The guard bars the way.',
    ],
    [
      'roll request block',
      'The lock clicks.\n```ROLL_REQUESTS_V1\n{"rolls":[{"formula":"1d20+4","dc":14}]}\n```',
      'The lock clicks.',
    ],
    [
      'brackets with dice and DC',
      'Dust lies thick. Make an Investigation check (1d20+4, DC 14).',
      'Dust lies thick. Make an Investigation check.',
    ],
    [
      'the verdict that the server writes',
      'The Stealth check to climb the shaft unheard failed (7 vs DC 14).',
      'The Stealth check to climb the shaft unheard failed.',
    ],
    ['picture request', 'The gate opens.\nVISUAL PROMPT: a gate, oil painting', 'The gate opens.'],
    [
      'tracker line',
      'The sun breaks over the wall. [HP 18/?] [Clock 0/6] [Scene: The Garden]',
      'The sun breaks over the wall.',
    ],
  ])('%s', (_name, raw, story) => {
    expect(live(raw)).toBe(story);
    expect(saved(raw)).toBe(story);
  });

  it('cuts only choices that the screen shows as buttons', () => {
    const raw = `${DM_OPTIONS_RELOAD.message}\n\n${CHOICES}`;
    expect(parseMessageOptions(raw).options).toHaveLength(3);
    expect(parseMessageOptions(raw).content).toBe(live(raw));
  });
});

describe('everything else is spoken, whole', () => {
  it.each([
    // The reviews of 12-25.
    'You find three things in the chest:\n- **A silver key**\n- **A torn map**\nBehind you, the door slams shut.',
    'You save 12 villagers.',
    'You check 2 of the bodies.',
    'You had 20 hit points; now you have 2 hit points.',
    'You have 2 hit points.',
    'You think the door is safe, but your Investigation check says otherwise.',
    'The goblin drops to 0 hit points and collapses.',
    'Your Perception check of 18 reveals a tripwire.',
    'I need a Perception check.',
    'Can you make a Dexterity saving throw?',
    'That outcome is not decided yet — the roll still has to be made.',
    'You rolled a 17.',
    'Your roll of 17 vs DC 14 holds.',
    'The words VISUAL PROMPT: are carved over the gate.',
    'Your total is 17.',
    'Armor Class: 16',
    'Roll 1d20+5.',
    // Choices that do not end the reply, and lists of the story.
    'The road forks.\n1. Take the left path.\n2. Take the right path.',
    'The notice lists the rules of the house:\n1. No blades past the bar.\n2. Pay before you drink.',
    'You weigh your options: A. Race for the hollow. B. Hide. Then you decide.',
    'The page is signed A. Vane and B. Harrow. You settle on Plan A. Then you go.',
    'The sign reads [HP 32/32] above the door (old, 7 feet tall).',
    'The brute (AC 16, HP 11) squares up.',
    '"I rolled a 17 on the d20," says the gambler. "Pay 12 gold."',
    `The Floor Steward hands you a slip: "${HANDOUT}"`,
    ONESHOT_ENDING_ENVELOPE.text,
    // Story with a rules word in it.
    'You think the door is safe, but your Investigation check says otherwise.',
    'The goblin drops to 0 hit points and collapses against the wall.',
    'Your Perception check of 18 reveals a tripwire across the stair.',
    'Your Stealth check fails, and the guard turns toward the sound.',
    'The guard has sworn to save the village, and he will not move.',
    "The saving throw is in fate's hands now, the old gambler whispers.",
    'You roll a 17 as the ground shakes, and the bridge holds.',
    'You rolled a 17, but the blade glances off his shoulder plate.',
    'The dragon has 200 hit points and a temper to match.',
    'With 3 hit points left, the captain still will not kneel.',
    'The poison burns you for 6 damage until you drink the antidote.',
    'You are safe until the Wisdom save at dawn.',
    'The spell needs a spell slot, yet the staff glows on its own.',
    'As a bonus action, you kick the stool under his feet.',
    'Your bonus action spent, you can only watch the rope burn.',
    'The armor class of heroes is long gone, the bard sings.',
    'His AC of 16 turns your blade aside with a shriek of metal.',
    'Your 17 beats the DC of 15, and the lock springs open.',
    'You beat the DC 15 lock with a hairpin and a prayer.',
    'The initiative is yours, and the bandits know it.',
    'You take the initiative and leap from the balcony.',
    'The attack comes at dawn, with 40 riders and no warning.',
    'An attack roll of thunder shakes the shutters.',
    'Damage to the hull is worse than you feared: 3 planks are gone.',
    'The wound deals 4 necrotic damage, and black veins crawl up your arm.',
    'Mira regains 5 hit points and opens her eyes.',
    'You heal for 7 hit points, though the scar will stay.',
    'The potion restores 9 hit points, and warmth floods your chest.',
    'The troll is at 12 HP and still grinning.',
    'The troll, now at 12 HP, still blocks the bridge.',
    'You have 5 hit points left and no potion.',
    'The healer counts your heartbeats and saves you a seat by the fire.',
    'Your Athletics carries you over the wall; the dogs miss you by an inch.',
    "History check or not, you know that crest: it is your father's.",
    'A Religion check of 9 tells you nothing, unless the cracked bell means something.',
    'You make the Dexterity save, and the fire rolls past your cloak.',
    'The floor gives way; make a Dexterity saving throw as you slide toward the pit.',
    'Make a Constitution saving throw, DC 12, or the venom takes hold.',
    'Roll a Strength check to hold the gate while Mira drops the bar.',
    'The 20 on the d20 gleams, and the whole tavern roars.',
    'On a natural 20 the crowd still tells the story of that throw.',
    'You gain 50 XP for the rescue, and the miller weeps with thanks.',
    'The die shows 3, and the gambler sweeps your coins away.',
    'He rolls 2 barrels down the ramp and scatters the guards.',
    'The cart rolls 17 feet and stops against the well.',
    'She rolls a cigarette and waits for your answer.',
    'The nature of the check on your papers is routine, the clerk says.',
    'Your insight saves her life, though she never learns it.',
    'You must save your strength, because the climb is long.',
    'The creature can regrow a limb, equal to any you cut.',
    'You may make an attack, Reeves says, but not before the bell.',
    'The chest is worth 250 gold, and its lock has a DC of 18.',
    'Lightning strikes for 2d6 damage and splits the old oak in two.',
    'The blast deals 8d6 fire damage, yet the statue does not even smoke.',
    'You fall 20 feet, take 7 bludgeoning damage, and land beside a skeleton.',
    'The wolf takes 3 damage and yelps; its pack answers from the trees.',
    'Your Persuasion works better than you hoped: the baron pours you a drink.',
    'Her Medicine check comes too late for the old man.',
    'You fail the save, and the world goes grey at the edges.',
    'Even at 1 hit point you do not let go of the rope.',
  ])('%s', (text) => {
    expect(live(text)).toBe(text.replace(/\*/g, '').replace(/\s+/g, ' '));
  });
});

it('speaks a lettered list that does not end the reply', () => {
  // The server and extractNarrativeContent cut such a list themselves; this is a saved segment.
  const text = 'The chart reads:\nA. North gate\nB. South gate\n\nYou fold it away.';
  expect(spoken([{ type: 'dm', text }] as NarrationSegment[])).toEqual([text.replace(/\s+/g, ' ')]);
});

describe('the read-along mark (#63)', () => {
  it('keeps the place and the words of the line on the screen', async () => {
    const shown = [
      { type: 'dm', text: '[HP 18/20] [Clock 0/6]' },
      { type: 'dm', text: 'The leap failed (7 vs DC 14).' },
      { type: 'dm', text: 'Dust settles.' },
    ] as NarrationSegment[];
    const cast = await VoiceDirector.castAISegments(
      VoiceDirector.validateAISegments(convertNarrationToAISegments(shown)),
      'session-1',
    );
    const clips = VoiceDirector.processAISegments(cast);

    expect(clips.map((clip) => clip.text)).toEqual(['The leap failed.', 'Dust settles.']);
    expect(clips.map((clip) => clip.source)).toEqual([
      { index: 1, text: shown[1]!.text },
      { index: 2, text: shown[2]!.text },
    ]);
  });
});

/**
 * Eldritch Invocations (2014 SRD 5.1, Warlock 2): the list with its prerequisites, how many a
 * Warlock knows, and which of them the game has (#2261). The picker, the server check and the
 * engine read this.
 */
export const ELDRITCH_INVOCATIONS = 'Eldritch Invocations';

type Pact = 'Blade' | 'Chain' | 'Tome';

interface Invocation {
  id: string;
  name: string;
  /** The Warlock level it needs, when that is more than 2. */
  level?: number;
  pact?: Pact;
  eldritchBlast?: true;
  /** What it does, for one that the game has. The others have no line and cannot be picked. */
  line?: string;
}

export const INVOCATIONS: readonly Invocation[] = [
  {
    id: 'agonizing-blast',
    name: 'Agonizing Blast',
    eldritchBlast: true,
    line: 'Each hit of your Eldritch Blast does more damage: add your Charisma modifier.',
  },
  { id: 'armor-of-shadows', name: 'Armor of Shadows' },
  { id: 'ascendant-step', name: 'Ascendant Step', level: 9 },
  { id: 'beast-speech', name: 'Beast Speech' },
  { id: 'beguiling-influence', name: 'Beguiling Influence' },
  { id: 'bewitching-whispers', name: 'Bewitching Whispers', level: 7 },
  { id: 'book-of-ancient-secrets', name: 'Book of Ancient Secrets', pact: 'Tome' },
  { id: 'chains-of-carceri', name: 'Chains of Carceri', level: 15, pact: 'Chain' },
  { id: 'devils-sight', name: "Devil's Sight" },
  { id: 'dreadful-word', name: 'Dreadful Word', level: 7 },
  { id: 'eldritch-sight', name: 'Eldritch Sight' },
  { id: 'eldritch-spear', name: 'Eldritch Spear', eldritchBlast: true },
  { id: 'eyes-of-the-rune-keeper', name: 'Eyes of the Rune Keeper' },
  { id: 'fiendish-vigor', name: 'Fiendish Vigor' },
  { id: 'gaze-of-two-minds', name: 'Gaze of Two Minds' },
  { id: 'lifedrinker', name: 'Lifedrinker', level: 12, pact: 'Blade' },
  { id: 'mask-of-many-faces', name: 'Mask of Many Faces' },
  { id: 'master-of-myriad-forms', name: 'Master of Myriad Forms', level: 15 },
  { id: 'minions-of-chaos', name: 'Minions of Chaos', level: 9 },
  { id: 'mire-the-mind', name: 'Mire the Mind', level: 5 },
  { id: 'misty-visions', name: 'Misty Visions' },
  { id: 'one-with-shadows', name: 'One with Shadows', level: 5 },
  { id: 'otherworldly-leap', name: 'Otherworldly Leap', level: 9 },
  { id: 'repelling-blast', name: 'Repelling Blast', eldritchBlast: true },
  { id: 'sculptor-of-flesh', name: 'Sculptor of Flesh', level: 7 },
  { id: 'sign-of-ill-omen', name: 'Sign of Ill Omen', level: 5 },
  { id: 'thief-of-five-fates', name: 'Thief of Five Fates' },
  { id: 'thirsting-blade', name: 'Thirsting Blade', level: 5, pact: 'Blade' },
  { id: 'visions-of-distant-realms', name: 'Visions of Distant Realms', level: 15 },
  { id: 'voice-of-the-chain-master', name: 'Voice of the Chain Master', pact: 'Chain' },
  { id: 'whispers-of-the-grave', name: 'Whispers of the Grave', level: 9 },
  { id: 'witch-sight', name: 'Witch Sight', level: 15 },
];

export const invocationById = (id: unknown): Invocation | undefined =>
  INVOCATIONS.find((invocation) => invocation.id === id);

/** What an invocation needs, in words, or null. */
export function invocationNeeds({ level, pact, eldritchBlast }: Invocation): string | null {
  const needs = [
    ...(level ? [`Warlock level ${level}`] : []),
    ...(pact ? [`Pact of the ${pact}`] : []),
    ...(eldritchBlast ? ['the Eldritch Blast cantrip'] : []),
  ];
  return needs.length > 0 ? `needs ${needs.join(' and ')}` : null;
}

/** The Warlock levels that give one more invocation. Level 2 gives two. */
const INVOCATION_LEVELS = [2, 2, 5, 7, 9, 12, 15, 18];

export interface InvocationHero {
  warlockLevel: number;
  knowsEldritchBlast: boolean;
  held: readonly string[];
}

/** Why the hero cannot take this invocation, or null. */
export function invocationRefusal(id: string, hero: InvocationHero): string | null {
  const invocation = invocationById(id);
  if (!invocation?.line) return `${invocation?.name ?? 'That invocation'} is not in the game yet`;
  if (hero.held.includes(id)) return `This hero already has ${invocation.name}`;
  const met =
    hero.warlockLevel >= (invocation.level ?? 2) &&
    // No screen asks for the Pact Boon yet, so no hero has one.
    !invocation.pact &&
    (!invocation.eldritchBlast || hero.knowsEldritchBlast);
  return met ? null : `${invocation.name} ${invocationNeeds(invocation)}`;
}

/**
 * The invocations a hero has to pick now, or null. Only those that the game has can be picked, so
 * `count` stops there; `waiting` more stay open for the day the game has others.
 */
export function owedInvocations(
  hero: InvocationHero,
): { level: number; count: number; waiting: number } | null {
  const open = INVOCATION_LEVELS.filter((level) => level <= hero.warlockLevel).slice(
    hero.held.length,
  );
  const offered = INVOCATIONS.filter(({ id }) => invocationRefusal(id, hero) === null).length;
  const count = Math.min(open.length, offered);
  return count > 0 ? { level: open[0], count, waiting: open.length - count } : null;
}

/** What Agonizing Blast adds to EACH hit of Eldritch Blast, one time for each beam. */
export function agonizingBlastBonus(
  hero: { warlockLevel: number; held: readonly string[] },
  charismaModifier: number,
): number {
  return hero.warlockLevel >= 2 && hero.held.includes('agonizing-blast') ? charismaModifier : 0;
}

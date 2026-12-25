/**
 * The words a story uses for one dead person (#2177). One owner: the server's memory rules and
 * the client's dead-NPC shadow both read it. Pure text in, spellings out.
 */
import { CREATURES } from './journal-person-words';

/** Words in front of a name that are a title, so the word after is the one people use. */
const TITLES = new Set(
  `the a an old young elder sir lady lord dame captain sergeant marshal brother sister mother
  father master mistress doctor king queen prince princess`.split(/\s+/),
);

/** Single words that name a kind of creature or a job, not one person. */
const KINDS = new Set(
  `guard bandit thug cultist soldier scout knight priest mage acolyte commoner noble spy assassin
  berserker veteran pirate raider brute archer mercenary sailor villager stranger figure`.split(
    /\s+/,
  ),
);

const isKind = (word: string): boolean => CREATURES.has(word) || KINDS.has(word);

/**
 * The spellings that mean this one person: the full name and, for a longer name, the first word
 * that is not a title. A creature or job ("goblin 2", "bandit captain", "giant rat") has none.
 * The surname counts too. A word another known person also carries does not count.
 */
export function deadPersonSpellings(name: string, knownNames: readonly string[] = []): string[] {
  const lower = name.trim().toLowerCase();
  const words = lower.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.some((word) => CREATURES.has(word) || /\d/.test(word))) return [];
  if (words.every((word) => TITLES.has(word) || isKind(word))) return [];
  const first = words.find((word) => !TITLES.has(word));
  if (words.length === 1 || !first || first.length < 3 || isKind(first)) return [lower];

  const own = untitled(lower);
  // "Aldous" or "Sir Aldous Crane" is this person again; "Aldous Vane" is somebody else.
  const others = knownNames
    .map(untitled)
    .filter(
      (other) => !other.every((w) => own.includes(w)) && !own.every((w) => other.includes(w)),
    );
  // "Brother Aldous of the Marsh" has no surname.
  const last = words.slice(1).some((word) => word === 'of' || word === 'the')
    ? first
    : own[own.length - 1]!;
  const lastIsTheirs =
    last !== first && last.length >= 3 && !isKind(last) && !others.some((o) => o.includes(last));
  const firstIsTheirs = !others.some((other) => other[0] === first);
  return [lower, ...(firstIsTheirs ? [first] : []), ...(lastIsTheirs ? [last] : [])];
}

const untitled = (name: string): string[] =>
  name
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word && !TITLES.has(word));

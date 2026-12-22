/**
 * Finds the NPCs a DM message names, so each one gets its own card even when the
 * message carries no tag for it (#2135). A short form counts only when exactly one
 * character in the campaign answers to it: a name we cannot settle gets no card,
 * never another character's card.
 */

import type { CampaignAsset } from '@/hooks/use-campaign-assets';

import { NAME_TITLES } from '@/utils/name-titles';

const TITLES = new Set([
  ...NAME_TITLES,
  ...['abbess', 'factor', 'brother', 'sister', 'father', 'mother', 'elder', 'saint', 'guard'],
]);
/** First words that are also ordinary words, so alone they name nobody ("Little Fig"). */
const ORDINARY = new Set([
  'little',
  'old',
  'young',
  'big',
  'great',
  'will',
  'may',
  'hope',
  'grace',
]);

function shortForms(name: string): string[] {
  const forms = new Set([name]);
  const words = name.split(/\s+/);
  // "The Young Ape on the Bank" has no short form: its last word is a place.
  if (words.length < 2 || words.some((word) => /^(of|on|in|at|from)$/i.test(word))) {
    return [...forms];
  }

  const first = words[0].toLowerCase();
  const last = words[words.length - 1];
  if (first === 'the' || TITLES.has(first)) {
    forms.add(words.slice(1).join(' '));
    forms.add(last);
    // A title alone is the character only as "the Abbess": "Lady Seraphine" is not Lady Mira.
    if (first !== 'the') {
      forms.add(`the ${words[0]}`);
      forms.add(`The ${words[0]}`);
    }
  } else {
    if (!ORDINARY.has(first) && !/['’]s$/.test(first)) forms.add(words[0]);
    if (!/['’]s$/.test(words[0])) forms.add(last);
  }
  return [...forms];
}

/** True when the capitalised words around a short form make it part of another name. */
function isPartOfAnotherName(text: string, start: number, end: number): boolean {
  if (/^\s+\p{Lu}[\p{L}]/u.test(text.slice(end))) return true;
  const before = /(\p{Lu}[\p{L}'’-]*)[ \t]+$/u.exec(text.slice(0, start));
  if (!before) return false;
  const word = before[1].toLowerCase();
  if (word === 'the' || TITLES.has(word)) return false;
  // A capital that only opens its sentence ("Then Brandt") is not a name.
  return !/(^|[.!?:]["'”’*)]*\s+|\n\s*|["“*(])$/u.test(text.slice(0, before.index));
}

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whole name, matched with its capitals: "the prophet" in prose is not "Prophet". */
const wholeName = (value: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}-])${escapeRegex(value)}(?![\\p{L}\\p{N}-])`, 'gu');

export function findNamedNpcs(text: string, assets: CampaignAsset[]): CampaignAsset[] {
  const people = assets.filter((asset) => asset.type === 'npc' || asset.type === 'character');
  const owners = new Map<string, Set<string>>();
  for (const person of people) {
    for (const form of shortForms(person.name)) {
      const names = owners.get(form) ?? new Set<string>();
      owners.set(form, names.add(person.name));
    }
  }

  // Longest first, and each match is blanked: "Ombu's Children" is the faction, not Ombu.
  const candidates = [
    ...assets
      .filter((asset) => asset.type !== 'npc' && asset.type !== 'character')
      .map((asset) => ({ form: asset.name.replace(/^The\s+/, ''), person: null })),
    ...people.flatMap((person) =>
      shortForms(person.name)
        .filter((form) => form === person.name || owners.get(form)?.size === 1)
        .map((form) => ({ form, person })),
    ),
  ].sort((a, b) => b.form.length - a.form.length);

  let rest = text;
  const found = new Map<string, { asset: CampaignAsset; at: number }>();
  for (const { form, person } of candidates) {
    rest = rest.replace(wholeName(form), (match, at: number) => {
      // Judged against the message as written, before any name was blanked.
      if (person && form !== person.name && isPartOfAnotherName(text, at, at + match.length)) {
        return match;
      }
      if (person?.type === 'npc') {
        const seen = found.get(person.key);
        if (!seen || at < seen.at) found.set(person.key, { asset: person, at });
      }
      return ' '.repeat(match.length);
    });
  }

  return [...found.values()].sort((a, b) => a.at - b.at).map((entry) => entry.asset);
}

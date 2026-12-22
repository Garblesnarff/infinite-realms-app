/**
 * Finds the NPCs a DM message names, so each one gets its own card even when the
 * message carries no tag for it (#2135). A short form counts only when exactly one
 * character in the campaign answers to it: a name we cannot settle gets no card,
 * never another character's card.
 */

import type { CampaignAsset } from '@/hooks/use-campaign-assets';

import { NAME_TITLES } from '@/utils/name-titles';

const TITLES = new Set([...NAME_TITLES, 'abbess', 'factor']);
/** First words that describe a character and are not a name ("Little Fig"). */
const DESCRIPTORS = new Set(['little', 'old', 'young', 'big', 'great']);

function shortForms(name: string): string[] {
  const forms = new Set([name]);
  const words = name.split(/\s+/);
  if (words.length < 2) return [...forms];

  const first = words[0].toLowerCase();
  const last = words[words.length - 1];
  // "The Young Ape on the Bank" has no short form: its last word is a place.
  if (words.some((word) => /^(of|on|in|at|from)$/i.test(word))) return [...forms];

  if (first === 'the') {
    forms.add(words.slice(1).join(' '));
    forms.add(last);
  } else if (TITLES.has(first)) {
    forms.add(words.slice(1).join(' '));
    forms.add(last);
    forms.add(words[0]);
  } else {
    if (!DESCRIPTORS.has(first) && !first.endsWith("'s")) forms.add(words[0]);
    if (!/['’]s$/.test(words[0])) forms.add(last);
  }
  return [...forms];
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
      if (person?.type === 'npc') {
        const seen = found.get(person.key);
        if (!seen || at < seen.at) found.set(person.key, { asset: person, at });
      }
      return ' '.repeat(match.length);
    });
  }

  return [...found.values()].sort((a, b) => a.at - b.at).map((entry) => entry.asset);
}

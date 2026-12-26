/**
 * One canonical spell id per spell (#254).
 *
 * The catalog carried two spells twice: the SRD row under its short name
 * ("Hideous Laughter", "Floating Disk") and the supplement row under the
 * PHB possessive form ("Tasha's Hideous Laughter", "Tenser's Floating
 * Disk"). The SRD id is canonical; the possessive form is an alias that
 * maps to it everywhere a spell reference is resolved, so a cast named
 * under either form matches a character recorded under the other, and
 * either form saves to the same `character_spells` row.
 *
 * Keys are the slug forms that actually arrive: the old catalog slug
 * ("tashas-hideous-laughter") and the slugified display name
 * ("tasha-s-hideous-laughter"). `canonicalSpellId` tries the raw ref
 * first, then its slug, so both forms resolve.
 *
 * RETIRED_SPELL_UUIDS covers `character_spells` rows written before the
 * dedupe: a row holding the retired duplicate UUID still reads as the
 * canonical spell. Rewriting those rows is a data migration that needs
 * Rob's line; until then they resolve here, not by rewriting data.
 */
export const SPELL_ID_ALIASES: Record<string, string> = Object.fromEntries(
  // The names that the SRD 5.1 leaves out, each with the id of its SRD spell (#2344).
  [
    ['bigby', 'hand', 'arcane-hand'],
    ['drawmij', 'instant-summons', 'instant-summons'],
    ['evard', 'black-tentacles', 'black-tentacles'],
    ['leomund', 'secret-chest', 'secret-chest'],
    ['leomund', 'tiny-hut', 'tiny-hut'],
    ['melf', 'acid-arrow', 'acid-arrow'],
    ['mordenkainen', 'faithful-hound', 'faithful-hound'],
    ['mordenkainen', 'magnificent-mansion', 'magnificent-mansion'],
    ['mordenkainen', 'private-sanctum', 'private-sanctum'],
    ['mordenkainen', 'sword', 'arcane-sword'],
    ['nystul', 'magic-aura', 'arcanists-magic-aura'],
    ['otiluke', 'freezing-sphere', 'freezing-sphere'],
    ['otiluke', 'resilient-sphere', 'resilient-sphere'],
    ['otto', 'irresistible-dance', 'irresistible-dance'],
    ['rary', 'telepathic-bond', 'telepathic-bond'],
    ['tasha', 'hideous-laughter', 'hideous-laughter'],
    ['tenser', 'floating-disk', 'floating-disk'],
  ].flatMap(([wizard, spell, id]) => [
    [`${wizard}s-${spell}`, id],
    [`${wizard}-s-${spell}`, id],
  ]),
);

/**
 * The retired duplicate catalog rows (#254), the one source for both maps below (#1909):
 * the client reads the canonical slug, the server's spell save the canonical catalog UUID.
 */
const RETIRED_SPELLS: ReadonlyArray<{ retiredId: string; slug: string; canonicalId: string }> = [
  {
    retiredId: '2f531b61-5626-5b7b-a9f9-bf935e580864', // Tasha's Hideous Laughter
    slug: 'hideous-laughter',
    canonicalId: '49679c17-4b59-5e1b-b9a2-8ed2f53f209e',
  },
  {
    retiredId: 'ce62cea7-640b-5439-a175-10289409f59b', // Tenser's Floating Disk
    slug: 'floating-disk',
    canonicalId: '14bccb17-1728-5095-ab6a-35b28812c6b7',
  },
];

/** Retired duplicate catalog UUID -> canonical frontend slug. */
export const RETIRED_SPELL_UUIDS: Record<string, string> = Object.fromEntries(
  RETIRED_SPELLS.map((spell) => [spell.retiredId, spell.slug]),
);

/** Retired duplicate catalog UUID -> canonical catalog UUID (#1803). */
export const RETIRED_SPELL_ID_TO_CANONICAL: Record<string, string> = Object.fromEntries(
  RETIRED_SPELLS.map((spell) => [spell.retiredId, spell.canonicalId]),
);

const slugifySpellRef = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** Map a spell reference (slug, display name, or old catalog id) to its canonical id. */
export function canonicalSpellId(ref: string): string {
  return SPELL_ID_ALIASES[ref] ?? SPELL_ID_ALIASES[slugifySpellRef(ref)] ?? ref;
}

/** A uuid of the `spells` table: it names no spell to a reader that does not have the table. */
export const isSpellUuid = (ref: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);

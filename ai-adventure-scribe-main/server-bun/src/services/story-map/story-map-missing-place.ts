/**
 * #2100 (a), count only: does a DM reply that sent no `place` name a place other than the
 * hero's current one? It reads the `<story_map>` block the DM was sent, so "listed" means listed
 * in that prompt: every `key (Name)` pair in it. A name counts when `generateAssetKey` of the name
 * is a whole run of words in `generateAssetKey` of the narration (the same rule #2100 (b) uses for
 * a name in `place`). No substring of a word, no partial name. The result only feeds a log flag.
 */
import { generateAssetKey } from '../../../../src/utils/asset-key';

const LISTED = / ([a-z0-9]+(?:-[a-z0-9]+)*) \(([^()\n]+)\)/g;
const CURRENT = /The hero is at ([a-z0-9]+(?:-[a-z0-9]+)*) \(/;

/**
 * `-word-word-`. generateAssetKey deletes punctuation, which would join words across a dash or
 * inside `[ASSET:location:key]`, so everything but letters, digits and apostrophes is a space.
 */
const asWords = (text: string): string =>
  `-${generateAssetKey(text.replace(/[^\p{L}\p{M}\p{N}'’]+/gu, ' '))}-`;

/**
 * #2100, count only: does the narration name a map place the block did not list, so the DM had
 * no key to send for it? Longer names are read first, so a listed "The Old Leeds Manor" is not
 * also an unlisted "Leeds Manor".
 */
export function namesUnlistedPlace(
  storyMapBlock: string,
  narration: string,
  mapPlaceNames: string[],
): boolean {
  const listed = new Set([...storyMapBlock.matchAll(LISTED)].map(([, , name]) => asWords(name)));
  const names = [...new Set([...listed, ...mapPlaceNames.map(asWords)])].sort(
    (a, b) => b.length - a.length,
  );
  let words = asWords(narration);
  for (const name of names) {
    if (name === '--' || !words.includes(name)) continue;
    if (!listed.has(name)) return true;
    while (words.includes(name)) words = words.replace(name, '-|-');
  }
  return false;
}

export function namesOtherListedPlace(storyMapBlock: string, narration: string): boolean {
  const current = CURRENT.exec(storyMapBlock)?.[1] ?? null;
  const listed = new Map<string, string>();
  for (const [, key, name] of storyMapBlock.matchAll(LISTED)) listed.set(key, asWords(name));
  const currentName = current === null ? undefined : listed.get(current);
  // Longest name first, so a name inside a longer one ("Leeds Manor" in "The Old Leeds Manor")
  // is read as the longer one. The current name is cut out ("|" is in no name) before the
  // shorter names are checked.
  const names = [...new Set(listed.values())].sort((a, b) => b.length - a.length);
  let words = asWords(narration);
  for (const name of names) {
    if (name === '--' || !words.includes(name)) continue;
    if (name !== currentName) return true;
    while (words.includes(name)) words = words.replace(name, '-|-');
  }
  return false;
}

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

export function namesOtherListedPlace(storyMapBlock: string, narration: string): boolean {
  const current = CURRENT.exec(storyMapBlock)?.[1] ?? null;
  const words = `-${generateAssetKey(narration)}-`;
  for (const [, key, name] of storyMapBlock.matchAll(LISTED)) {
    if (key === current) continue;
    const nameKey = generateAssetKey(name);
    if (nameKey !== '' && words.includes(`-${nameKey}-`)) return true;
  }
  return false;
}

import { supabase } from '@/integrations/supabase/client';
import logger from '@/lib/logger';
import { userDataApi } from '@/services/user-data-api';
import { generateAssetKey } from '@/utils/asset-key';
import { NAME_TITLES as TITLES } from '@/utils/name-titles';
import {
  deriveAssetDisplayName,
  isAssetNamePresentAroundTag,
  normalizeAssetTagsInContent,
} from '@/utils/normalize-asset-tags';

// Asset type definition for post-processing
export interface AssetInfo {
  type: string;
  key: string;
  name: string;
}

/**
 * Prepared asset item with pre-compiled regex pattern for performance
 */
export interface PreparedMatchItem {
  text: string;
  asset: AssetInfo;
  pattern: RegExp;
  isSingleWordOrAlias: boolean;
}

const STOP_WORDS = new Set([
  ...TITLES,
  'the',
  'an',
  'a',
  'manager',
  'guard',
  'innkeeper',
  'tavern',
  'chef',
  'cook',
  'baker',
  'smith',
  'butcher',
  'of',
  'and',
  'or',
  'in',
  'on',
  'at',
  'to',
  'from',
  'with',
]);

/**
 * Generate candidate aliases for NPC assets (quoted epithets stripped, titles stripped, short forms)
 */
export function generateNpcAliases(fullName: string): string[] {
  const candidates = new Set<string>();
  const trimmedFull = fullName.trim();
  if (!trimmedFull) return [];

  candidates.add(trimmedFull);

  // Unquoted form if quotes exist
  if (trimmedFull.includes('"') || trimmedFull.includes("'")) {
    const unquoted = trimmedFull.replace(/["']/g, '').replace(/\s+/g, ' ').trim();
    if (unquoted) candidates.add(unquoted);

    // Form outside quotes
    const outsideQuotes = trimmedFull
      .replace(/["'][^"']*["']/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (outsideQuotes) candidates.add(outsideQuotes);
  }

  // Handle titles/honorifics stripping
  const lowerFull = trimmedFull.toLowerCase();
  let titleStripped = '';
  for (const title of TITLES) {
    if (lowerFull.startsWith(title + ' ')) {
      titleStripped = trimmedFull.slice(title.length + 1).trim();
      if (titleStripped) candidates.add(titleStripped);
      break;
    }
  }

  // Handle " of " stripping (e.g., Sir Gareth of Oakhaven -> Sir Gareth)
  const ofIndex = lowerFull.indexOf(' of ');
  if (ofIndex > 0) {
    const beforeOf = trimmedFull.slice(0, ofIndex).trim();
    if (beforeOf) candidates.add(beforeOf);
  }

  if (titleStripped) {
    const lowerTitleStripped = titleStripped.toLowerCase();
    const ofIndexStripped = lowerTitleStripped.indexOf(' of ');
    if (ofIndexStripped > 0) {
      const beforeOfStripped = titleStripped.slice(0, ofIndexStripped).trim();
      if (beforeOfStripped) candidates.add(beforeOfStripped);
    }
  }

  // Leading proper-noun run / first word
  for (const cand of Array.from(candidates)) {
    const words = cand.replace(/["']/g, '').split(/\s+/);
    if (words.length > 1) {
      const firstWord = words[0].replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '');
      if (firstWord && /^[A-Z]/.test(firstWord) && !STOP_WORDS.has(firstWord.toLowerCase())) {
        candidates.add(firstWord);
      }
    }
  }

  // Clean and filter candidates
  const validAliases: string[] = [];
  for (const candidate of candidates) {
    const clean = candidate.replace(/^[^a-zA-Z0-9"'`]+|[^a-zA-Z0-9"'`]+$/g, '').trim();
    if (clean.length < 2) continue;

    // Check if single-word candidate is in stop words
    const isSingleWord = !clean.includes(' ');
    if (isSingleWord && STOP_WORDS.has(clean.toLowerCase())) {
      continue;
    }

    validAliases.push(clean);
  }

  return validAliases;
}

// Module-level cache for assets to avoid re-fetching
let cachedAssets: { campaignId: string; assets: AssetInfo[] } | null = null;

// ⚡ Bolt: Cache for prepared assets (sorted and with compiled regexes)
// to avoid O(N log N) sorting and O(N) regex compilation on every AI response.
let preparedAssetsCache: {
  originalAssets: AssetInfo[];
  prepared: PreparedMatchItem[];
} | null = null;

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ASSET_TAG_PATTERN = /\[ASSET:[^\]]+\]/gi;
const ASSET_TAG_KEY_PATTERN = /^\[ASSET:[^:\]]+:([^\]]+)\]$/i;

/**
 * Drop asset tags that do not have their derived entity name next to them.
 * Normalize first so repairable bare tags are retained rather than dropped.
 */
function guardAssetTags(text: string): string {
  const normalizedText = normalizeAssetTagsInContent(text);

  return normalizedText.replace(ASSET_TAG_PATTERN, (tag, offset, wholeText) => {
    const keyMatch = tag.match(ASSET_TAG_KEY_PATTERN);
    const derivedName = keyMatch ? deriveAssetDisplayName(generateAssetKey(keyMatch[1])) : '';

    if (isAssetNamePresentAroundTag(wholeText, offset, tag.length, derivedName)) return tag;

    logger.warn('[Asset Post-Processing] Dropped asset tag without visible entity name', { tag });
    return '';
  });
}

/**
 * The short forms a DM uses beyond the first word (#2135): a name without its "The", and a
 * surname that no other asset's name contains.
 */
function shortNpcAliases(asset: AssetInfo, assets: AssetInfo[]): string[] {
  const name = asset.name.trim();
  if (/["]| of /i.test(name)) return [];

  const aliases = /^the\s+\S+\s+\S/i.test(name) ? [name.replace(/^the\s+/i, '')] : [];
  const words = name.split(/\s+/);
  const surname = words[words.length - 1];
  if (words.length > 1 && /^[A-Z]/.test(surname) && surname.length > 2) {
    const wholeWord = new RegExp(`\\b${escapeRegex(surname)}\\b`, 'i');
    const owners = new Set(assets.filter((a) => wholeWord.test(a.name)).map((a) => a.key));
    if (owners.size === 1) aliases.push(surname);
  }

  return aliases.filter((alias) => !STOP_WORDS.has(alias.toLowerCase()));
}

/**
 * Internal helper to prepare assets for processing (alias generation, sorting, and regex compilation)
 */
function getPreparedAssets(assets: AssetInfo[]): PreparedMatchItem[] {
  // Return cached version if it's the exact same array reference
  if (preparedAssetsCache && preparedAssetsCache.originalAssets === assets) {
    return preparedAssetsCache.prepared;
  }

  const candidateMap = new Map<AssetInfo, string[]>();
  const aliasToAssetKeys = new Map<string, Set<string>>();

  for (const asset of assets) {
    const isNpc = asset.type === 'npc' || asset.type === 'character';
    const aliases = isNpc
      ? [...new Set([...generateNpcAliases(asset.name), ...shortNpcAliases(asset, assets)])]
      : [asset.name];
    candidateMap.set(asset, aliases);

    for (const alias of aliases) {
      const lowerAlias = alias.toLowerCase().trim();
      if (!aliasToAssetKeys.has(lowerAlias)) {
        aliasToAssetKeys.set(lowerAlias, new Set());
      }
      aliasToAssetKeys.get(lowerAlias)!.add(asset.key);
    }
  }

  const prepared: PreparedMatchItem[] = [];

  for (const asset of assets) {
    const aliases = candidateMap.get(asset) || [asset.name];
    for (const alias of aliases) {
      const lowerAlias = alias.toLowerCase().trim();
      const isFullName = alias.toLowerCase() === asset.name.toLowerCase();

      const matchingKeys = aliasToAssetKeys.get(lowerAlias);
      if (!isFullName && matchingKeys && matchingKeys.size > 1) {
        continue;
      }

      prepared.push({
        text: alias,
        asset,
        pattern: new RegExp(`\\b${escapeRegex(alias)}\\b`, 'i'),
        isSingleWordOrAlias: !alias.includes(' ') || !isFullName,
      });
    }
  }

  // Sort match items by text length (longest first) so fuller forms win
  prepared.sort((a, b) => b.text.length - a.text.length);

  preparedAssetsCache = {
    originalAssets: assets,
    prepared,
  };

  return prepared;
}

/**
 * A match counts only as a proper noun: it starts with a capital, and every capitalized word
 * of the alias is capitalized in the text (so "the manager" is not "The Manager").
 */
function isProperNounUse(matched: string, aliasText: string): boolean {
  if (!/^[A-Z]/.test(matched)) return false;

  const matchedWords = matched.split(/\s+/);
  return aliasText.split(/\s+/).every((word, i) => {
    const aliasWord = word.replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '');
    if (!/^[A-Z]/.test(aliasWord) || ['The', 'An', 'A', 'Of'].includes(aliasWord)) return true;
    return /^[^a-zA-Z]*[A-Z]/.test(matchedWords[i] ?? '');
  });
}

/**
 * The introduction rule (#2135): one word of a longer name ("Rye", "Gate", "Ines") may be an
 * ordinary word, so it means this entity only after a longer form of the name has appeared.
 * Returns where in `text` that was, -1 when an earlier message did it, or Infinity for never.
 */
function introducedAt(
  asset: AssetInfo,
  items: PreparedMatchItem[],
  text: string,
  earlierText: string,
): number {
  let first = Infinity;
  for (const item of items) {
    if (item.asset !== asset || !item.text.includes(' ')) continue;
    const pattern = new RegExp(item.pattern.source, 'gi');
    const isUse = (match: RegExpMatchArray) => isProperNounUse(match[0], item.text);
    if ([...earlierText.matchAll(pattern)].some(isUse)) return -1;
    first = Math.min(first, [...text.matchAll(pattern)].find(isUse)?.index ?? Infinity);
  }
  return first;
}

/**
 * Post-process AI response to automatically insert asset tags
 * Scans for entity names and inserts [ASSET:type:key] before them. `earlierText` is what the
 * DM said before `text`; it only decides which one-word names are already introduced.
 */
export function insertAssetTags(text: string, assets: AssetInfo[], earlierText = ''): string {
  let result = text;

  if (!assets || assets.length === 0) return guardAssetTags(result);

  const preparedItems = getPreparedAssets(assets);

  // Same length as `result`, with tags and already-named entities blanked, so a short name
  // never matches inside a longer one ("Ombu" in "Ombu's Heart-Knot"). Two names that only
  // stand close to each other both get their tag (#2135).
  let claimed = result.replace(ASSET_TAG_PATTERN, (tag) => '\0'.repeat(tag.length));

  for (const item of preparedItems) {
    const { asset, text: aliasText, pattern } = item;

    const isShortForm = !aliasText.includes(' ') && aliasText !== asset.name;
    const after = isShortForm ? introducedAt(asset, preparedItems, result, earlierText) : -1;

    const matches = [...claimed.matchAll(new RegExp(pattern.source, 'gi'))].filter(
      (match) => match.index > after && isProperNounUse(match[0], aliasText),
    );
    if (matches.length === 0) continue;

    for (const match of matches) {
      const end = match.index + match[0].length;
      claimed = claimed.slice(0, match.index) + '\0'.repeat(match[0].length) + claimed.slice(end);
    }

    // A place or scene tag outranks the story map's current place (#1953), so only the DM
    // writes one: a passing mention must not replace the scene art (#2135).
    if (asset.type === 'location' || asset.type === 'scene') continue;

    // Skip if tag already exists for this asset
    const existingTag = `[ASSET:${asset.type}:${asset.key}]`;
    if (result.includes(existingTag)) continue;

    // The DM's own tag already stands at this name.
    let insertIndex = matches[0].index;
    const before = result.slice(0, insertIndex);
    if (/\[ASSET:[^\]]*\][\s*]*(?:(?:the|an|a)\s+)?$/i.test(before)) continue;

    // Walk back past leading markdown markers so the tag lands outside any emphasis span.
    // Handles "*Name", "**Name", "* Name", "** Name" (space between marker and name).
    const trailingEmphasis = before.match(/\*+\s*$/);
    if (trailingEmphasis) {
      insertIndex -= trailingEmphasis[0].length;
    }

    const tag = `[ASSET:${asset.type}:${asset.key}] `;
    result = result.slice(0, insertIndex) + tag + result.slice(insertIndex);
    claimed = claimed.slice(0, insertIndex) + '\0'.repeat(tag.length) + claimed.slice(insertIndex);
  }

  return guardAssetTags(result);
}

/**
 * Apply asset tag post-processing to response text
 * Uses cached assets from fetchCampaignAssetsForPrompt
 */
export function applyAssetPostProcessing<T extends { text: string }>(
  response: T,
  earlierText = '',
): T {
  if (!cachedAssets || !cachedAssets.assets.length) {
    const processedText = guardAssetTags(response.text);
    if (processedText === response.text) return response;

    return {
      ...response,
      text: processedText,
    };
  }
  const processedText = insertAssetTags(response.text, cachedAssets.assets, earlierText);
  if (processedText !== response.text) {
    logger.info(
      `[Asset Post-Processing] Inserted asset tags for ${cachedAssets.assets.length} available assets`,
    );
  }
  return {
    ...response,
    text: processedText,
  };
}

/**
 * Normalize a character name for player-character matching: case, surrounding
 * punctuation and a leading article are ignored, so "The Apprentice" matches
 * "apprentice". Mirrors the server's PC-name comparison
 * (server-bun/src/tactical/seating.ts `comparableName`, #2438).
 * Callers must guard the empty-name case themselves: '' folds to '', and
 * '' === '' would match any other empty name.
 */
export function normalizePcName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^["'([{]+|["')\]}.,!?;:]+$/g, '')
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * #708: true when an asset line names the player's own character. The
 * premade templates are the confirmed source; any same-named asset (e.g. an
 * NPC chunk row) gets the same marking so the DM never introduces the PC as
 * a separate NPC.
 */
function isPlayerCharacterAsset(
  assetName: string,
  playerCharacterName: string | undefined,
): boolean {
  if (!playerCharacterName) return false;
  const pc = normalizePcName(playerCharacterName);
  return pc.length > 0 && normalizePcName(assetName) === pc;
}

/**
 * Fetch campaign assets for AI prompt injection
 * Returns a formatted string listing available visual assets
 *
 * #708: when `playerCharacterName` is given, the player's own premade
 * template line is marked as the player's character so the DM does not
 * introduce them as a separate NPC. The line (and its tag) stays: the tag
 * is how the player's portrait renders.
 */
export async function fetchCampaignAssetsForPrompt(
  starterCampaignId: string,
  playerCharacterName?: string,
): Promise<string> {
  const assets: AssetInfo[] = [];

  try {
    // ⚡ Bolt: Parallelize fetching of character templates and campaign chunks
    // to reduce total latency in the AI prompt generation pipeline.
    const [charactersResult, chunksResult] = await Promise.all([
      userDataApi.listStarterCharacterTemplates(starterCampaignId),
      supabase
        .from('campaign_chunks')
        .select('entity_name, chunk_type, metadata')
        .eq('campaign_id', starterCampaignId)
        .not('entity_name', 'is', null)
        .not('metadata->image_url', 'is', null),
    ]);

    const characters = charactersResult;
    const chunks = chunksResult.data;

    if (characters) {
      for (const char of characters) {
        if (char.portrait_url) {
          assets.push({
            type: 'character',
            key: char.template_key || generateAssetKey(char.name),
            name: char.name,
          });
        }
      }
    }

    if (chunks) {
      for (const chunk of chunks) {
        const metadata = chunk.metadata as Record<string, unknown> | null;
        const imageUrl = metadata?.image_url as string | undefined;

        if (imageUrl && chunk.entity_name) {
          let assetType = 'npc'; // recognized fallback
          const chunkType = chunk.chunk_type as string;
          if (chunkType.startsWith('npc')) assetType = 'npc';
          else if (chunkType === 'location') assetType = 'location';
          else if (chunkType === 'item') assetType = 'item';
          else if (chunkType === 'monster' || chunkType === 'encounter') assetType = 'monster';
          else if (chunkType === 'faction') assetType = 'faction';
          else if (chunkType === 'scene') assetType = 'scene';
          else if (chunkType.startsWith('character')) assetType = 'character';

          assets.push({
            type: assetType,
            key: generateAssetKey(chunk.entity_name),
            name: chunk.entity_name,
          });
        }
      }
    }
  } catch (error) {
    logger.warn('[AIService] Failed to fetch campaign assets for prompt:', error);
    return '';
  }

  if (assets.length === 0) {
    cachedAssets = null;
    return '';
  }

  // Cache assets for post-processing use (insertAssetTags)
  cachedAssets = { campaignId: starterCampaignId, assets };

  // Format for AI prompt with strong instructions
  const prompt = `
<available_visual_assets>
<MANDATORY_REQUIREMENT>
You MUST include [ASSET:type:key] tags when introducing ANY entity from this list.
These tags display artwork to the player - WITHOUT the tag, the player sees NO image.

FORMAT: Place the tag IMMEDIATELY BEFORE the entity's name on first mention.
CORRECT: "As you enter, [ASSET:npc:elara] Elara greets you."
INCORRECT: "As you enter, Elara greets you [ASSET:npc:elara]."
</MANDATORY_REQUIREMENT>

${assets
  .map((a) =>
    isPlayerCharacterAsset(a.name, playerCharacterName)
      ? `- ${a.name} [ASSET:${a.type}:${a.key}] — THIS IS THE PLAYER'S OWN CHARACTER. Do NOT introduce them as an NPC; use this tag when the narration refers to the player.`
      : `- ${a.name} [ASSET:${a.type}:${a.key}]`,
  )
  .join('\n')}
</available_visual_assets>`;

  return prompt;
}

/**
 * Get currently cached assets
 */
export function getCachedAssets(): AssetInfo[] {
  return cachedAssets?.assets || [];
}

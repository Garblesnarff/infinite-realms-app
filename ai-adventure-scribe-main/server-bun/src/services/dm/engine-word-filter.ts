/**
 * The rules engine has no place in the story (#2236): 3 to 4 of 20 fight replies said things like
 * "The engine decides you hit". The words are taken out of the reply; the request to the DM stays
 * as it is. A real engine (a siege engine, a ship's engine, a creature with that name) stays: when
 * the reply, the player or the fight speaks of one, nothing is changed.
 */
import {
  engineWordShadowPatterns,
  MAX_CHECKED_REPLY_CHARS,
} from '../../../../shared/narration-board-shadow.js';
import { logger } from '../../lib/logger.js';

const ENGINE = String.raw`(?:the|our|your)\s+(?:(?:game|rules?|combat|dice)\s+)?engine`;
const RULES = String.raw`(?:says?|said|decides?|decided|rules|ruled|reports?|reported|determines?|determined|confirms?|confirmed|declares?|declared|states|stated)`;
const HAPPENS = String.raw`(?:lands?|landed|hits?|misses|missed|strikes?|struck|connects?|falls?|fell|fails?|goes|is|are|was|were|has|have|deals?|takes?|took|bites?|finds?|glances?)`;

/** "The engine confirms that your blow lands." keeps "Your blow lands." */
const LEAD_IN = new RegExp(
  String.raw`^${ENGINE}\s+(?:has\s+)?${RULES}\s*,?\s+(?:that\s+|(?=(?:you|it|he|she|they)\s)|(?=(?:your|the|its|his|her|their)\s+(?:\w+\s+){1,3}${HAPPENS}\b))`,
  'i',
);
const ACCORDING_FIRST = new RegExp(String.raw`^according\s+to\s+${ENGINE}\s*,\s*`, 'i');
const ACCORDING_LAST = new RegExp(String.raw`\s*,?\s+according\s+to\s+${ENGINE}\b(?!\w)`, 'gi');
/** ", the engine says," in the middle of a sentence. */
const ASIDE = new RegExp(
  String.raw`,\s+(?:as\s+)?${ENGINE}\s+(?:has\s+)?${RULES}\s*(?:,|(?=\.))`,
  'gi',
);
/** "a hit confirmed by the engine" */
const BY_ENGINE = new RegExp(
  String.raw`(\b(?:confirmed|resolved|decided|ruled|rolled|reported|declared|determined))\s+by\s+${ENGINE}\b`,
  'gi',
);
const BY_ENGINE_ONCE = new RegExp(BY_ENGINE.source, 'i');
const ANY_ENGINE = /\bengines?\b/gi;
const RULES_ENGINE = new RegExp(String.raw`(?:^|[^\w-])${ENGINE}(?![\w-])`, 'gi');

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const reworded = (sentence: string): string => {
  const next = sentence
    .replace(LEAD_IN, '')
    .replace(ACCORDING_FIRST, '')
    .replace(ACCORDING_LAST, '')
    .replace(ASIDE, '')
    .replace(BY_ENGINE, '$1');
  return next === sentence ? sentence : capitalized(next);
};

export interface EngineWordResult {
  text: string;
  reworded: number;
  dropped: number;
}

/**
 * The text without the rules engine. A sentence that is about nothing else goes; what stays keeps
 * its exact bytes. Speech is never changed. Null when there is nothing to change, or when it is not
 * sure that the engine is the rules engine.
 */
export function withoutRulesEngine(text: string): EngineWordResult | null {
  if (text.length > MAX_CHECKED_REPLY_CHARS || !/\bengine\b/i.test(text)) return null;
  // Same length, so an index in one is an index in the other.
  const prose = text
    .replace(/"[^"]*"|“[^“”]*”/g, (speech) => '_'.repeat(speech.length))
    .replace(/^[ \t]*⚙[^\n]*$/gm, (line) => '_'.repeat(line.length));
  const engines = prose.match(ANY_ENGINE)?.length ?? 0;
  if (!engines || engines !== (prose.match(RULES_ENGINE)?.length ?? 0)) return null;
  // "The Engine" in the middle of a sentence is a name.
  if (/[a-z,;] the Engine\b/.test(prose)) return null;

  const result: EngineWordResult = { text: '', reworded: 0, dropped: 0 };
  let at = 0;
  for (const match of prose.matchAll(/[^.!?\n]+(?:[.!?]+|(?=\n)|$)[ \t]*/g)) {
    const start = match.index;
    const end = start + match[0].length;
    const own = text.slice(start, end);
    const sentence = own.trim();
    result.text += text.slice(at, start);
    at = end;
    if (!engineWordShadowPatterns(match[0].trim()).length && !BY_ENGINE_ONCE.test(match[0])) {
      result.text += own;
      continue;
    }
    const lead = own.slice(0, own.indexOf(sentence));
    const next = reworded(sentence);
    if (next !== sentence && !/\bengine\b/i.test(next)) {
      result.reworded += 1;
      result.text += lead + next + own.slice(lead.length + sentence.length);
    } else {
      result.dropped += 1;
    }
  }
  result.text = (result.text + text.slice(at)).replace(/\n{3,}/g, '\n\n').trim();
  if (!result.reworded && !result.dropped) return null;
  // A story of one sentence stays: an empty reply is worse than the word.
  return /[a-z]/i.test(result.text) ? result : null;
}

/** Whether the request is one of a fight: an action to declare, or the telling of what it did. */
function fightState(prompt: string): { telling: boolean } | null {
  const state = /<immutable_game_state>([\s\S]*?)<\/immutable_game_state>/.exec(prompt)?.[1];
  try {
    const { isInCombat, resolutionOnly } = JSON.parse(state ?? '{}') as Record<string, unknown>;
    return isInCombat === true || resolutionOnly === true
      ? { telling: resolutionOnly === true }
      : null;
  } catch {
    return null;
  }
}

/** The names in the fight, its scene, and the player's own words in a declaration. */
function speaksOfAnEngine(prompt: string, telling: boolean): boolean {
  const names = [...prompt.matchAll(/^[→ ]?\s*\d+\.\s+\S+\s*\|\s*([^|\n]+)\|/gm)].map((m) => m[1]);
  const scene = /^Scene setting \([^)]*\): (.*)$/m.exec(prompt)?.[1] ?? '';
  const place = /<current_scene>([\s\S]*?)<\/current_scene>/.exec(prompt)?.[1] ?? '';
  // The telling's message is the engine's JSON, which has the word in its notes.
  const player = telling
    ? ''
    : (/<player_input>([\s\S]*?)<\/player_input>/.exec(prompt)?.[1] ?? '');
  return [...names, scene, place, player].some((text) => /\bengines?\b/i.test(text));
}

/** Takes the rules engine out of a fight reply, in the text and in its voice segments. */
export function removeRulesEngine(
  envelope: Record<string, unknown>,
  prompt: string,
  sessionId: string | null | undefined,
): boolean {
  if (typeof envelope.text !== 'string') return false;
  const fight = fightState(prompt);
  if (!fight || speaksOfAnEngine(prompt, fight.telling)) return false;
  const result = withoutRulesEngine(envelope.text);
  if (!result) return false;
  envelope.text = result.text;
  if (Array.isArray(envelope.narration_segments)) {
    envelope.narration_segments = envelope.narration_segments.flatMap((segment) => {
      if (typeof segment?.text !== 'string' || !/\bengine\b/i.test(segment.text)) return [segment];
      const kept = withoutRulesEngine(segment.text)?.text;
      if (kept) return [{ ...segment, text: kept }];
      // A segment that is only such a sentence went out of the text too.
      return engineWordShadowPatterns(segment.text).length ? [] : [segment];
    });
  }
  // Counts only, no prose. The telling has no `DM_FIGHT_PROSE_CHECKED` line of its own.
  logger.info({
    msg: 'DM_ENGINE_WORD_REMOVED',
    sessionId: sessionId ?? null,
    telling: fight.telling,
    reworded: result.reworded,
    dropped: result.dropped,
  });
  return true;
}

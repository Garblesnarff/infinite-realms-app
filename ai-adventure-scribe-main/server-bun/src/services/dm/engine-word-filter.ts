/**
 * The rules engine has no place in the story (#2236): 3 to 4 of 20 fight replies said things like
 * "The engine decides you hit". The words are taken out of the reply; the request to the DM stays
 * as it is. A real engine (a siege engine, a ship's engine, a creature with that name) stays: when
 * the reply, the player or the fight speaks of one, nothing is changed.
 */
import { MAX_CHECKED_REPLY_CHARS } from '../../../../shared/narration-board-shadow.js';
import { logger } from '../../lib/logger.js';

const ENGINE = String.raw`(?:the|our|your)\s+(?:(?:game|rules?|combat|dice)\s+)?engine`;
const THEN = String.raw`(?:(?:has|have|now|then|also|finally|duly|just)\s+){0,2}`;
const RULES = String.raw`(?:says?|said|tells\s+you|told\s+you|decides?|decided|rules|ruled|reports?|reported|determines?|determined|confirms?|confirmed|declares?|declared|states|stated|finds|found|calls|called|scores|scored|counts|counted|records|recorded|registers|registered|resolves?|resolved)`;
const VERDICT = String.raw`(?:clean\s+|solid\s+|critical\s+|clear\s+|glancing\s+)?(?:hit|miss|success|failure|crit)`;
/** A verb behind "it", "the arrow" or "Goblin 2". A list, because "Marta's wounds" has no verb. */
const DOES = String.raw`(?:is|was|has|had|does|did|will|can|cannot|can't|won't|isn't|wasn't|doesn't|didn't|hasn't|(?:hit|miss|land|strike|connect|fall|fail|go|come|take|deal|find|glance|fly|bite|cut|slice|sink|slam|drive|catch|crack|break|tear|rip|pierce|punch|drop|die|collapse|crumple|stagger|stumble|reel|sway|hold|stand|remain|lose|suffer|save|succeed|pass|resist|dodge|block|escape|move|stay|get|knock|push|win|act|slip|slide|skid|bounce|ring|graze|burn|scream|howl|flash|drive|swing|recover|regain|gain|need|start|end|keep|stop|turn|leave|reach|survive|step|lunge|leap|retreat|yield|snarl|growl)(?:e?s)|flies|misses|took|hit|struck|fell|flew|went|held|lost|bit|cut|found|sank|caught|broke|came|drove|missed|landed|glanced|failed|dropped|dodged|blocked|slipped|staggered|stumbled|collapsed|died|won|stood)`;
const NOUN_WORD = String.raw`(?:(?!(?:as|that|which|who|where|when|while|until|if|and|but|or|so|because|with|like)\b)[\w'’-]+\s+)`;
/** Whether the words after "the engine says" are a sentence of their own. */
const IS_CLAUSE = new RegExp(
  [
    String.raw`^(?:you|they|we|(?:both|two|three|all|your|the|his|her|its|their)\s+(?:\w+\s+)?\w+s|both)\s+(?:\w+ly\s+)?(?:hit|miss|land|strike|connect|fall|fail|take|deal|find|glance|drive|cut|have|are|were|do|lose|slip|hold|get|go|catch|\w+ed)\b`,
    String.raw`^(?:it|he|she|this|that|nobody|nothing|no\s+\w+)\s+(?:\w+ly\s+)?${DOES}\b`,
    String.raw`^(?:the|your|its|his|her|their|an?|one)\s+${NOUN_WORD}{1,4}${DOES}\b`,
    // A name: "Goblin 2 takes", "Marta's blade bites".
    String.raw`^[A-Z][\w'’-]*\s+${NOUN_WORD}{0,3}${DOES}\b`,
  ].join('|'),
);
/** The same, and "you swing", "you loose": what a person does, whatever it is. */
const PERSON_DOES =
  /^(?:you|they|we|I)\s+(?!(?:an?|the|and|or|your|of|to|as|at|in|on|dead|prone|unconscious|safe|alive|out|down|up|free)\b)(?!(?!(?:sw|br|fl|spr|st|cl)ing\b)\w+ing\b)[a-z]+/i;
const VERDICT_CLAUSE = /^(?:it|the|your|his|her|its|their|this|that)\s+(?:[\w'’-]+\s+){0,3}is\s/i;
/** "A clean hit." */
const VERDICT_ALONE = new RegExp(String.raw`^an?\s+${VERDICT}\b`, 'i');

/** Whether the text has a subject and its verb somewhere: "With a hit confirmed, your axe bites." */
const isWholeSentence = (text: string): boolean =>
  text
    .split(/[,;:—–]\s*(?:(?:and|but|as|while|so)\s+)?|\s+(?:and|but|as|while|so)\s+/)
    .filter((part) => !VERDICT_ALONE.test(part))
    .some((part) => IS_CLAUSE.test(part) || PERSON_DOES.test(part) || VERDICT_CLAUSE.test(part));

/** "The strike a miss": the thing and its verdict, with no verb. */
const THING_VERDICT = new RegExp(
  String.raw`^((?:the|your|its|his|her|their|this|that)\s+(?:[\w'’-]+\s+){0,2}?(?!as\b)[\w'’-]+)\s+(?:as\s+|to\s+be\s+)?(an?\s+${VERDICT}\b.*)$`,
  'is',
);
const IT_VERDICT = new RegExp(
  String.raw`^(?:it|this|that)\s+(?:as\s+|to\s+be\s+)?(an?\s+${VERDICT}\b.*)$`,
  'is',
);
/** "The hit, so what do you do next?", "a miss." */
const ONLY_VERDICT = new RegExp(String.raw`^(?:the|an?|your)\s+(${VERDICT})\b(.*)$`, 'is');
/** One creature or group behind "to", and nothing that hangs on it ("to Goblin 1 with your axe"). */
const DAMAGE_TO =
  /^(\d+\s+(?:points?\s+of\s+)?(?:\w+\s+)?damage)\s+to\s+((?:(?!(?:and|or|with|from|by|in|on|at|as|for|while|to|then|but|plus|damage|each)\b)[\w'’-]+\s*){1,4})([,.!?].*)?$/is;
/** "You", "both goblins", "the goblins": they take, and Goblin 1 takes. */
const TAKES_AS_MANY =
  /^(?:you|they|we|both\b.*|all\b.*|(?:the|two|three|four)\s+(?:\w+\s+)*\w*[^s\W]s)$/i;

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** What stands behind "the engine says", as words of its own. Null when they make no sentence. */
function ownWords(rest: string, inside: boolean): string | null {
  const that = /^that\s+/i.exec(rest);
  const words = that ? rest.slice(that[0].length) : rest;
  const verdict = IT_VERDICT.exec(words);
  if (verdict) return inside ? verdict[1] : `It is ${verdict[1]}`;
  const thing = THING_VERDICT.exec(words);
  if (thing && !IS_CLAUSE.test(thing[1])) return `${thing[1]} is ${thing[2]}`;
  const only = ONLY_VERDICT.exec(words);
  // "The hit lands" is a sentence; "the hit", alone or before a comma, is a verdict.
  if (only && /^\s*(?:$|[.!?,;—–]|(?:for|on|against|with|by|to)\b)/i.test(only[2])) {
    const article = `a ${only[1].toLowerCase()}${only[2]}`;
    return inside ? article : `It is ${article}`;
  }
  const damage = DAMAGE_TO.exec(words);
  if (damage) {
    const target = damage[2].trim();
    const more = damage[3] ?? '';
    // "5 damage to Goblin 1, Goblin 2 and the ogre": more than one, so it is not read apart.
    if (/^,\s*(?:and\s+)?(?:\d+|[A-Z]|the\s)/.test(more)) return null;
    return `${target} ${TAKES_AS_MANY.test(target) ? 'take' : 'takes'} ${damage[1]}${more}`;
  }
  return IS_CLAUSE.test(words) ? words : null;
}

const LEAD_IN = new RegExp(
  String.raw`^(?:(?:and|but|so|then|now),?\s+)?${ENGINE}\s+${THEN}${RULES}\s*[,:]?\s+(.+)$`,
  'is',
);
const VERDICT_IS = new RegExp(
  String.raw`^${ENGINE}(?:['’]s)?\s+(?:ruling|verdict|result|outcome)\s*(?:is(?:\s+(?:clear|in))?\s*)?[:,—–]?\s+(.+)$`,
  'is',
);
const ACCORDING_FIRST = new RegExp(
  String.raw`^(?:according\s+to|per|by)\s+${ENGINE}(?:['’]s\s+\w+)?\s*,\s*`,
  'i',
);
const ACCORDING_INSIDE = new RegExp(
  String.raw`\s*,?\s+(?:according\s+to|per)\s+${ENGINE}\b(?!['’\w-])`,
  'gi',
);
/** ", the engine says," in the middle or at the end. */
const ASIDE = new RegExp(
  String.raw`,\s+(?:as\s+|or\s+so\s+)?${ENGINE}\s+${THEN}${RULES}(?:\s+(?:it|this|so))?\s*(?:,|(?=[.!?]))`,
  'gi',
);
/** ", and the engine rules it a hit for 5 damage" */
const SECOND_PART = new RegExp(
  String.raw`^(.*?)(,?\s+(?:and|but|as|while)\s+|\s*[;—–]\s*|:\s+)${ENGINE}\s+${THEN}${RULES}\s*,?\s+(.+)$`,
  'is',
);
/** "As the engine resolves the blow, Goblin 1 staggers." */
const FIRST_PART = new RegExp(
  String.raw`^((?:as|when|once|while|after)\s+${ENGINE}\s+${THEN}(?:${RULES}|process\w*|works?|rolls?|speaks|spoke|spoken|settles?|settled)\b[^,]*),\s*(.+)$`,
  'is',
);
/** A result in that part would be lost with it: a hit, a miss, damage, a number, a name, a death. */
const HOLDS_A_RESULT =
  /\b(?:hits?|miss(?:es|ed)?|damage|crit\w*|success\w*|succeed\w*|fail\w*|pass\w*|saved?|saves|dead|dies|died|down|falls?|kill\w*|prone|lands?|landed|wound\w*|one|two|three|four|five|six|seven|eight|nine|ten|that)\b|\d/i;
const GIVES_YOU = new RegExp(
  String.raw`^${ENGINE}\s+${THEN}(?:gives|grants|hands)\s+you\s+(.+)$`,
  'is',
);
/** "a hit confirmed by the engine" */
const BY_ENGINE = new RegExp(
  String.raw`(,?\s+(?:as\s+)?)(confirmed|resolved|decided|ruled|rolled|reported|declared|determined)\s+by\s+${ENGINE}\b(?!['’\w-])`,
  'gi',
);
/** Nothing in it but the engine at work: "The engine has resolved your attack." */
const NOTHING_ELSE = new RegExp(
  String.raw`^${ENGINE}\s+${THEN}(?:(?:resolves?|resolved|process(?:es|ed)|calculates?|calculated|decides?|decided|considers?|considered|settles?|settled|speaks|spoke|spoken|updates?|updated)(?:\s+(?:the|your|this|its|his|her|their|that|each)\s+(?:\w+\s+)?(?:attacks?|blows?|strikes?|swings?|actions?|turns?|rolls?|results?|outcomes?|rounds?|exchanges?|dice|die|moves?|numbers|fate)|\s+(?:it|everything))?)\s*[.!…]*$`,
  'i',
);

/** The sentence without the rules engine, null when it says nothing else, or as it was. */
function reworded(sentence: string): string | null {
  if (NOTHING_ELSE.test(sentence)) return null;
  const pieces = (text: string): string => {
    const lead = LEAD_IN.exec(text) ?? VERDICT_IS.exec(text);
    if (lead) return ownWords(lead[1], false) ?? text;
    const gives = GIVES_YOU.exec(text);
    if (gives) return `You have ${gives[1]}`;
    const first = FIRST_PART.exec(text);
    // Any capital letter behind the first word is a name.
    if (first) return HOLDS_A_RESULT.test(first[1]) || /\s[A-Z]/.test(first[1]) ? text : first[2];
    const second = SECOND_PART.exec(text);
    if (second) {
      const [, before, link, rest] = second;
      if (/^(?:it|this|so)\s*[.!?]*$/i.test(rest))
        return before + (/[.!?]+$/.exec(rest)?.[0] ?? '');
      const own = ownWords(rest, true);
      if (!own) return text;
      return /^an?\s/.test(own) ? `${before}, ${own}` : before + link + own;
    }
    return text;
  };
  const next = pieces(
    sentence
      .replace(ACCORDING_FIRST, '')
      .replace(ACCORDING_INSIDE, '')
      .replace(ASIDE, '')
      .replace(BY_ENGINE, (_all, before: string, verb: string) =>
        // "A hit, confirmed by the engine" needs no "confirmed"; "with a hit confirmed" keeps it.
        before.includes(',') ? '' : `${before}${verb}`,
      ),
  ).trim();
  const isGood = next !== sentence && !/\bengine\b/i.test(next) && isWholeSentence(next);
  return isGood ? capitalized(next) : sentence;
}

const ANY_ENGINE = /\bengines?\b/gi;
const RULES_ENGINE = new RegExp(String.raw`(?:^|[^\w-])${ENGINE}(?![\w-])`, 'gi');
/** Things that have an engine. "Train" and "ship" as verbs only make the filter do less. */
const MACHINE =
  /\b(?:cars?|trucks?|lorry|trains?|locomotives?|railway|ships?|airships?|steamships?|steamers?|boats?|submarines?|planes?|aircraft|helicopters?|tanks?|vehicles?|motor(?:s|bikes?|cycles?|cars?)?|machines?|machinery|generators?|boilers?|pistons?|turbines?|throttle|gears|automobiles?|rockets?|starships?|spaceships?|spacecraft|mechs?)\b/i;

export interface EngineWordResult {
  text: string;
  reworded: number;
  dropped: number;
}

/** Whether a piece of text says nothing but that the engine works. */
export const isOnlyTheEngine = (text: string): boolean => NOTHING_ELSE.test(text.trim());

/**
 * The text without the rules engine. Only the words about the engine go: a sentence is dropped when
 * nothing else is in it, and it stays as it was when the rest is no good sentence, because the word
 * is a smaller fault than a lost hit. Speech is never changed. Null when nothing changes, or when it
 * is not sure that the engine is the rules engine.
 */
export function withoutRulesEngine(text: string): EngineWordResult | null {
  if (text.length > MAX_CHECKED_REPLY_CHARS || !/\bengine\b/i.test(text)) return null;
  // Same length, so an index in one is an index in the other.
  const prose = text
    .replace(/"[^"]*"|“[^“”]*”/g, (speech) => '_'.repeat(speech.length))
    .replace(/^[ \t]*⚙[^\n]*$/gm, (line) => '_'.repeat(line.length));
  const engines = prose.match(ANY_ENGINE)?.length ?? 0;
  if (!engines || engines !== (prose.match(RULES_ENGINE)?.length ?? 0)) return null;
  // "The Engine" in the middle of a sentence is a name, and a car has an engine of its own.
  if (/[a-z,;] the Engine\b/.test(prose) || MACHINE.test(prose)) return null;

  const result: EngineWordResult = { text: '', reworded: 0, dropped: 0 };
  let at = 0;
  for (const match of prose.matchAll(/[^.!?\n]+(?:[.!?…]+|(?=\n)|$)[ \t]*/g)) {
    const start = match.index;
    const end = start + match[0].length;
    const own = text.slice(start, end);
    result.text += text.slice(at, start);
    at = end;
    const sentence = own.trim();
    // Speech in the sentence: the words around it are not read apart, so it stays.
    if (!/\bengine\b/i.test(match[0]) || match[0].includes('__') || sentence.length > 1_000) {
      result.text += own;
      continue;
    }
    const next = reworded(sentence);
    if (next === null) {
      result.dropped += 1;
      continue;
    }
    if (next !== sentence) result.reworded += 1;
    result.text += own.replace(sentence, () => next);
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

/** A real engine by its own name. The rules of the request never write one. */
const REAL_ENGINE =
  /\b(?:siege|steam|war|diesel|petrol|jet|fire|gas|brass|clockwork|gnomish|infernal|ship['’]s|car['’]s|train['’]s|great)\s+engines?\b|\bengines\b|\bengine[ -](?:rooms?|driver|block|house)\b/i;

/** Whether the campaign, the scene, the story so far or the player speaks of a thing with an engine. */
function speaksOfAnEngine(prompt: string, systemPrompt: string, telling: boolean): boolean {
  if (REAL_ENGINE.test(prompt) || REAL_ENGINE.test(systemPrompt)) return true;
  const block = (source: string, tag: string): string =>
    new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(source)?.[1] ?? '';
  const names = [...prompt.matchAll(/^[→ ]?\s*\d+\.\s+\S+\s*\|\s*([^|\n]+)\|/gm)].map((m) => m[1]);
  // The history also has the "⚙️ Engine:" lines, so only machines are read there.
  const told = block(prompt, 'conversation_history');
  const own = [
    ...names,
    /^Scene setting \([^)]*\): (.*)$/m.exec(prompt)?.[1] ?? '',
    block(prompt, 'current_scene'),
    block(systemPrompt, 'campaign_details'),
    block(prompt, 'campaign_details'),
    // The telling's message is the engine's JSON, which has the word in its notes.
    telling ? '' : block(prompt, 'player_input'),
  ];
  return MACHINE.test(told) || own.some((text) => /\bengine\b/i.test(text) || MACHINE.test(text));
}

/** Takes the rules engine out of a fight reply, in the text and in its voice segments. */
export function removeRulesEngine(
  envelope: Record<string, unknown>,
  prompt: string,
  sessionId: string | null | undefined,
  systemPrompt = '',
): boolean {
  if (typeof envelope.text !== 'string') return false;
  const fight = fightState(prompt);
  if (!fight || speaksOfAnEngine(prompt, systemPrompt, fight.telling)) return false;
  const result = withoutRulesEngine(envelope.text);
  if (!result) return false;
  envelope.text = result.text;
  if (Array.isArray(envelope.narration_segments)) {
    envelope.narration_segments = envelope.narration_segments.flatMap((segment) => {
      if (typeof segment?.text !== 'string' || !/\bengine\b/i.test(segment.text)) return [segment];
      const kept = withoutRulesEngine(segment.text)?.text;
      if (kept) return [{ ...segment, text: kept }];
      // A segment that is only such a sentence went out of the text too.
      return isOnlyTheEngine(segment.text) ? [] : [segment];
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

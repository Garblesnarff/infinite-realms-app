export interface TypedRest {
  type: 'short' | 'long';
  /** "I rest." names no length: the length in the DM's reply counts, when it has one. */
  unsure: boolean;
}

/**
 * #751: a rest the player types ("I take a long rest…") is a rest even when the DM reply
 * carries no `rest`. A question or a negation is not a declaration.
 */
function declaredRest(text: string): 'short' | 'long' | null {
  const t = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/\?\s*$/.test(t) || /^(can|could|should|shall|may|do|does|is|are|will|would)\b/.test(t))
    return null;
  if (/\b(?:not|never|don'?t|won'?t|can'?t|cannot|refuse to|no)\b/.test(t)) return null;
  if (
    /^(?:i|we) (?:take|begin|start|have) (?:a |the )?(?:full |long |full long )rest\b/.test(t) ||
    /^(?:i|we) rest (?:for|through) the night\b/.test(t) ||
    /^(?:i|we) (?:sleep|rest) (?:for )?(?:eight|8) hours\b/.test(t)
  ) {
    return 'long';
  }
  if (
    /^(?:i|we) (?:take|begin|start|have) (?:a |the )?short rest\b/.test(t) ||
    /^(?:i|we) rest for an hour\b/.test(t) ||
    /^(?:i|we) take a breather\b/.test(t)
  ) {
    return 'short';
  }
  return null;
}

const LEAD = '(?:(?:ok|okay|alright|all right|well|so|then),? )?';
const WANT = '(?:(?:want|would like|am going|are going) to |will )?';
const WHO = `(?:(?:i|we) ${WANT}|(?:i|we)'(?:ll|d like to|m going to|re going to) |let's |let us )`;
const GOING = "(?:i am|i'm|we are|we're) ";
/** The only words that may follow the rest: a place, a time, or that nobody keeps watch. */
const MORE =
  '(?: (?:here|now|tonight|early)' +
  '| (?:in|at) (?:the|my|our) (?:tavern|inn|camp|room|cave|tent|barn|temple|house)' +
  '| by the (?:fire|campfire)' +
  '| for the (?:night|day)' +
  '| (?:until|till) (?:the )?(?:next )?(?:morning|dawn|daybreak|sunrise)){0,3}' +
  '(?:,? (?:with )?no (?:guards?|watch|fire)(?: tonight)?)?(?:,? please)?';
const only = (words: string): RegExp => new RegExp(`^${LEAD}(?:${words})${MORE}$`);

const LONG = only(
  `(?:${WHO})?take a (?:full |full long |long )rest|(?:a )?(?:full|long) rest` +
    `|${GOING}taking a (?:full |long )rest` +
    `|${WHO}(?:sleep|go to (?:bed|sleep)(?: and sleep)?|sleep (?:through )?the (?:whole )?night)` +
    `|${GOING}going to (?:bed|sleep)` +
    `|${WHO}rest (?:for the night|(?:until|till) (?:the )?(?:next )?(?:morning|dawn|daybreak|sunrise))`,
);
const SHORT = only(
  `(?:${WHO})?take a (?:quick )?short rest|(?:a )?short rest` +
    `|${GOING}taking a (?:quick )?short rest|${WHO}rest for (?:an|one) hour`,
);
const PLAIN = only(`${WHO}(?:take a )?rest`);

/** The rest is not now: such a message declares nothing beyond what #751 reads. */
const NOT_NOW = /\b(?:after|before|first|later|tomorrow|if|when|once|unless)\b/;
/** Somebody's speech. An apostrophe inside a word is not a quote. */
const QUOTE = /["“”«»]|(?:^|\s)'/;

/**
 * #2336: more sentences are a rest, but only when the last sentence of the message is the rest
 * and nothing else. All other text is read as before.
 */
export function typedRest(text: string): TypedRest | null {
  const declared = declaredRest(text);
  if (declared) return { type: declared, unsure: false };

  const t = text.toLowerCase().replace(/[‘’]/g, "'").replace(/[*_]/g, '').trim();
  if (t.endsWith('?') || NOT_NOW.test(t) || QUOTE.test(t)) return null;
  const last = t
    .split(/[.!?;…\n]/)
    .map((sentence) => sentence.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .pop();
  if (!last) return null;
  if (LONG.test(last)) return { type: 'long', unsure: false };
  if (SHORT.test(last)) return { type: 'short', unsure: false };
  return PLAIN.test(last) ? { type: 'short', unsure: true } : null;
}

export function typedRestType(text: string): 'short' | 'long' | null {
  return typedRest(text)?.type ?? null;
}

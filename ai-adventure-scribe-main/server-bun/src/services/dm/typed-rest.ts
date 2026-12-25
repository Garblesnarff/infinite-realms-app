/**
 * #751: a rest the player types ("I take a long rest…") is a rest even when the DM reply
 * carries no `rest`. A question or a refusal is not a declaration.
 *
 * #2336: the message must START with the declaration, in the first person or as the bare words
 * "Long rest." So "I tell him to rest" and "the rest of the gold" are not rests. A "no" that
 * belongs to something else ("no guards tonight") takes nothing back.
 */
export interface TypedRest {
  type: 'short' | 'long';
  /** "I rest." names no length: the length in the DM's reply counts, when it has one. */
  unsure: boolean;
}

const WHO =
  "^(?:(?:i|we)(?: (?:want|would like|decide|am going|are going) to| will)? |(?:i|we)'(?:ll|d like to|m going to|re going to) |let's |let us )";
const TAKE = '(?:take|begin|start|have) (?:a |the )?';
const starts = (words: string): RegExp => new RegExp(`${WHO}(?:${words})`);

const LONG = starts(`${TAKE}(?:full long|long|full) rest\\b`);
const SHORT = starts(
  `${TAKE}(?:quick |brief )?short rest\\b|rest for (?:an|one) hour\\b|take a breather\\b`,
);
const NIGHT = starts(
  '(?:sleep|rest) (?:(?:for|through) )?the (?:whole )?night\\b' +
    '|(?:sleep|rest) (?:for )?(?:eight|8) hours\\b' +
    '|(?:sleep|rest) (?:until|till) (?:the )?(?:next )?(?:morning|dawn|daybreak|sunrise)\\b' +
    '|go to (?:bed|sleep)(?=$|[.,;!]| (?:now|early|here|tonight|in|at|on|under|by|near|beside|and(?! breakfast)|until|till|for the (?:night|day)|for (?:eight|8) hours)\\b)',
);
const PLAIN = starts('(?:take a )?rest(?: here| now)?[.! ]*$');
const BARE = /^(?:take )?(?:a |the )?(long|full|short) rest(?: here| now| please)?[.! ]*$/;

/** "the full rest of the gold", "a long rest tomorrow", "a long rest when we are home". */
const NOT_NOW =
  /^,? (?:of (?:the|my|our|his|her|their)|later|soon|tomorrow|some ?day|one day|when|if|unless|once|as soon as|(?:at|in) the next)\b/;
/** "I take a long rest in town if they let us in": the first sentence sets a condition. */
const CONDITION = /^[^.!;]* (?:if|unless|once|as soon as) /;
/** "…, no, wait", "… or not", "… but not here". */
const TAKEN_BACK =
  /[.,;:!–—-] ?(?:no|nope|wait|actually|never ?mind|scratch that)(?=[.,;:!–—-]|$| (?:i|we|wait|not)\b)|\b(?:or not|but not (?:here|now|yet|today|tonight)|not (?:now|yet|really))\b/;
/** In bed, and not asleep. */
const AWAKE =
  /\b(?:pretend\w*|awake|wait(?:ing)? (?:for|until)|listen\w*|keep (?:watch|guard)|stay up)\b/;

export function typedRest(text: string): TypedRest | null {
  const t = text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (/\?$/.test(t) || /^(can|could|should|shall|may|do|does|is|are|will|would)\b/.test(t)) {
    return null;
  }
  const bare = BARE.exec(t);
  if (bare) return { type: bare[1] === 'short' ? 'short' : 'long', unsure: false };
  if (PLAIN.test(t)) return { type: 'short', unsure: true };

  const night = NIGHT.exec(t);
  const long = night ?? LONG.exec(t);
  const said = long ?? SHORT.exec(t);
  if (!said) return null;
  const after = t.slice(said[0].length);
  if (NOT_NOW.test(after) || CONDITION.test(after) || TAKEN_BACK.test(after)) return null;
  if (night && AWAKE.test(after)) return null;
  return { type: long ? 'long' : 'short', unsure: false };
}

export function typedRestType(text: string): 'short' | 'long' | null {
  return typedRest(text)?.type ?? null;
}

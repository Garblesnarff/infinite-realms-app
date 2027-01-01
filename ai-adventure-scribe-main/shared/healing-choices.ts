/**
 * #2291: the choices under a question of the engine about a healing spell. They stand in the text of
 * the system row, in the lettered form of the DM's options (`parseMessageOptions`), so a reload shows
 * them again and no field is added on the way to the screen.
 */
export const healingChoices = (choices: readonly string[]): string =>
  choices.map((choice, index) => `${String.fromCharCode(65 + index)}. ${choice}`).join('\n');

export const hasHealingChoices = (text: string): boolean =>
  /\n[A-Z]\. I do not cast it\.$/.test(text);

const plain = (words: string): string =>
  words
    .trim()
    .replace(/[.!]+$/, '')
    .toLowerCase();

/**
 * The choice that a typed answer means, when the question is the newest line: its letter, its
 * number, its text, or its target ("Bram", "myself"). Null: the words are a new message.
 */
export function typedHealingChoice(newestLine: string, typed: string): string | null {
  if (!hasHealingChoices(newestLine)) return null;
  if (!/[\p{L}\p{N}]/u.test(typed)) return null;
  const answer = plain(typed) === 'me' ? 'myself' : plain(typed);
  const choices = [...newestLine.matchAll(/^([A-Z])\. (.+)$/gm)].map(([, letter, text], index) => ({
    text,
    names: [letter, String(index + 1), text].map(plain),
    target: plain(/ on (.+?)(?: at \w+ level)?\.$/.exec(text)?.[1] ?? ''),
  }));
  const only = (matches: typeof choices): string | null =>
    matches.length === 1 ? matches[0].text : null;
  const exact = only(choices.filter(({ names, target }) => [...names, target].includes(answer)));
  if (exact || /^(?:the|of|and|an?)$/.test(answer)) return exact;
  // "Bram" for Bram Stone, when only one choice has that name.
  return only(
    choices.filter(
      ({ target }) =>
        !/^(?:the party|someone outside the party)$/.test(target) &&
        ` ${target} `.includes(` ${answer} `),
    ),
  );
}

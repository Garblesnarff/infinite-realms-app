/**
 * #2291: the engine's question about a healing spell. The server test asserts that the route answers
 * `playerInput` with `line` and posts the first choice back; the client test asserts that the row
 * shows each choice as a button and that a tap sends exactly its text.
 */
export const HEALING_QUESTION = {
  playerInput: 'I open the door and cast Cure Wounds on the fighter at 2nd level.',
  line: [
    'Who gets Cure Wounds? Nothing is spent yet.',
    '',
    'A. I cast Cure Wounds on Bram Stone at 2nd level.',
    'B. I cast Cure Wounds on myself at 2nd level.',
    'C. I cast Cure Wounds on someone outside the party at 2nd level.',
    'D. I do not cast it.',
  ].join('\n'),
  choices: [
    'I cast Cure Wounds on Bram Stone at 2nd level.',
    'I cast Cure Wounds on myself at 2nd level.',
    'I cast Cure Wounds on someone outside the party at 2nd level.',
    'I do not cast it.',
  ],
} as const;

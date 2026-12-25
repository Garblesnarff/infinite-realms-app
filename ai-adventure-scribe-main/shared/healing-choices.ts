/**
 * #2291: the choices under a question of the engine about a healing spell. They stand in the text of
 * the system row, in the lettered form of the DM's options (`parseMessageOptions`), so a reload shows
 * them again and no field is added on the way to the screen.
 */
export const healingChoices = (choices: readonly string[]): string =>
  choices.map((choice, index) => `${String.fromCharCode(65 + index)}. ${choice}`).join('\n');

export const hasHealingChoices = (text: string): boolean =>
  /\n[A-Z]\. I do not cast it\.$/.test(text);

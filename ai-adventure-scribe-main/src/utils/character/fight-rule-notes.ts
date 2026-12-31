export const NO_FIGHT_RULE = 'A fight has no rule for it yet.';

/** #2261: what a fight does with a feature whose text promises more. Keys are the feature names. */
const NOTES: Record<string, string> = {
  // A shortsword or a dart is a finesse or ranged weapon, so it uses Dexterity already.
  'Martial Arts': `A shortsword or a dart can already use your Dexterity. For unarmed strikes and the martial arts die: ${NO_FIGHT_RULE}`,
  'Uncanny Dodge': NO_FIGHT_RULE,
  'Deflect Missiles': NO_FIGHT_RULE,
  Frenzy: NO_FIGHT_RULE,
  'Cutting Words': NO_FIGHT_RULE,
  'Channel Divinity: Preserve Life': NO_FIGHT_RULE,
  'Channel Divinity: Sacred Weapon': NO_FIGHT_RULE,
  'Channel Divinity: Turn the Unholy': NO_FIGHT_RULE,
  'Open Hand Technique': NO_FIGHT_RULE,
  'Fast Hands': NO_FIGHT_RULE,
  'Sculpt Spells': NO_FIGHT_RULE,
};

export const fightRuleNote = (featureName: string): string | undefined => NOTES[featureName];

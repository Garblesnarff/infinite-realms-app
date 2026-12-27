import {
  PICTURES_A_DAY,
  PREMIUM_VOICE_MINUTES_A_MONTH,
  STORY_TURNS_A_DAY,
} from '../../shared/plan-features';

/**
 * What Legend adds, for the price page and the account page (#2393). First what a player loves, his
 * hero and his story; then the numbers, which are the server's own limits.
 */
export const LEGEND_ADDS: readonly string[] = [
  'Make your own heroes',
  'Take a hero into every adventure',
  'The full chronicle of each session, with a picture and a link to share',
  `Up to ${STORY_TURNS_A_DAY.pro} story turns a day`,
  `Up to ${PICTURES_A_DAY.pro} AI pictures a day`,
  `Premium voice narration · ${PREMIUM_VOICE_MINUTES_A_MONTH} minutes a month`,
];

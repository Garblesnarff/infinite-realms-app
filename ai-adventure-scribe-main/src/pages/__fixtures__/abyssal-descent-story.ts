/**
 * The real Abyssal Descent premise (#1974). SOURCE_PREMISE is the Core Premise
 * line of the content repo's abyssal-descent.md; STORED_PREMISE is what the
 * ingest wrote for it (its first 497 characters and "..."), the text Hark saw
 * on the campaign page as "…Inspired by The Descent, D..." before Read more.
 */
export const SOURCE_PREMISE =
  'The party joins an expedition to descend the Infinite Chasm, a vertical cave system that supposedly reaches the center of the earth. What begins as scientific exploration becomes a nightmare as the depths reveal horrors that shatter sanity—impossible geometry, creatures that exist outside normal reality, and the crushing realization that something at the bottom is calling them down. Equipment fails, party members disappear or go mad, and the only way out is through. Inspired by The Descent, Dead Space, and cosmic horror, this campaign asks: what happens when you descend too far and the darkness begins descending into you?';

export const STORED_PREMISE = `${SOURCE_PREMISE.slice(0, 497)}...`;

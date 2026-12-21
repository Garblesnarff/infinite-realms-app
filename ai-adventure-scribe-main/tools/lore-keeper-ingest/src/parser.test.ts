import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { test } from 'bun:test';

import { parseOverview, shortenPremise } from './parser.js';

// Fixture overviews live in __fixtures__/, read the same way as chunker.test.ts.
const fixture = (name: string) =>
  readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8');

test('one-shot overview: the Estimated Length line parses as a single session (#829)', () => {
  // The fixture carries the exact line from #829 finding 6:
  // "**Estimated Length:** One-shot — 1 session (2–4 hours)".
  // Before the fix this parsed as "2-4" — the hours range leaked into
  // estimatedSessions and the detail page rendered it as "2-4 sessions".
  const campaign = parseOverview(fixture('one-shot-overview.md'), 'Completed/Horror/twelve-bells');
  assert.deepEqual(campaign, {
    id: 'twelve-bells',
    slug: 'twelve-bells',
    title: 'Twelve Bells',
    genre: ['mystery', 'gothic horror'],
    tone: ['tense', 'mournful'],
    difficulty: 'medium',
    levelRange: '3-3',
    estimatedSessions: '1',
    premise:
      'The abbey bell has rung twelve times for a thirteenth year running, and every villager who hears the final toll forgets one name. The party has until midnight to climb the bell tower, face the keeper who collects the names, and decide which single memory the village can afford to lose.',
  });
});

test('the exact one-shot line on its own parses as "1"', () => {
  const campaign = parseOverview(
    '# Twelve Bells\n\n**Estimated Length:** One-shot — 1 session (2–4 hours)\n',
    'twelve-bells',
  );
  assert.equal(campaign.estimatedSessions, '1');
});

test('a bare "1 session" length parses as "1"', () => {
  const campaign = parseOverview('# X\n\n**Estimated Length:** 1 session\n', 'x');
  assert.equal(campaign.estimatedSessions, '1');
});

test('the fallback does not turn an hours range into sessions', () => {
  assert.equal(
    parseOverview('# Z\n\nEstimated Length: 2-4 hours\n', 'z').estimatedSessions,
    undefined,
  );
  assert.equal(
    parseOverview('# Z\n\n**Estimated Length:** 2–4 hours\n', 'z').estimatedSessions,
    undefined,
  );
  // Two-digit bounds: without the \b after the capture group, the trailing
  // \d+ backtracks a digit and the hours lookahead passes mid-number,
  // yielding "10-1" / "3-1" (#829 round 2).
  assert.equal(
    parseOverview('# Z\n\nEstimated Length: 10-12 hours\n', 'z').estimatedSessions,
    undefined,
  );
  assert.equal(
    parseOverview('# Z\n\nEstimated Length: 3-10 hours\n', 'z').estimatedSessions,
    undefined,
  );
});

test('the fallback still reads a bare session range with no unit', () => {
  assert.equal(parseOverview('# Y\n\nEstimated Length: 6-10\n', 'y').estimatedSessions, '6-10');
});

test('full-campaign overview parses exactly as before (pin)', () => {
  const campaign = parseOverview(
    fixture('full-campaign-overview.md'),
    'Completed/Fantasy/the-sunken-meridian',
  );
  assert.deepEqual(campaign, {
    id: 'the-sunken-meridian',
    slug: 'the-sunken-meridian',
    title: 'The Sunken Meridian',
    genre: ['exploration', 'seafaring fantasy'],
    tone: ['wondrous', 'perilous', 'hopeful'],
    difficulty: 'hard',
    levelRange: '1-8',
    estimatedSessions: '8-12',
    premise:
      "A drowned meridian line of ley power has resurfaced off the coast, and every chart in the admiralty is suddenly wrong. The party sails the shifting straits aboard a borrowed brig, racing a cartographers' guild that would sell the new map to the highest bidder, while the sea itself keeps redrawing the route home.",
  });
});

test('a range followed by the singular "session" still parses as the full range', () => {
  // The bare-count branch must not capture the tail of a range in this
  // shape ("12" from "8-12 session") and shadow the fallback (#829 round 3).
  assert.equal(
    parseOverview('# W\n\nEstimated Length: 8-12 session campaign\n', 'w').estimatedSessions,
    '8-12',
  );
  assert.equal(
    parseOverview('# W\n\n**Estimated Length:** 8–12 session adventure\n', 'w').estimatedSessions,
    '8-12',
  );
  assert.equal(
    parseOverview('# W\n\n**Estimated Length:** 3-5 session adventure\n', 'w').estimatedSessions,
    '3-5',
  );
});

test('an en-dash session range normalizes to a hyphen range', () => {
  assert.equal(
    parseOverview('# W\n\n**Estimated Length:** 8–12 sessions\n', 'w').estimatedSessions,
    '8-12',
  );
});

test('a long premise ends at a whole sentence, not inside a word (#1974)', () => {
  // The Abyssal Descent Core Premise (629 characters) used to be stored as
  // "...Inspired by The Descent, D...".
  const premise =
    'The party joins an expedition to descend the Infinite Chasm, a vertical cave system that supposedly reaches the center of the earth. What begins as scientific exploration becomes a nightmare as the depths reveal horrors that shatter sanity—impossible geometry, creatures that exist outside normal reality, and the crushing realization that something at the bottom is calling them down. Equipment fails, party members disappear or go mad, and the only way out is through. Inspired by The Descent, Dead Space, and cosmic horror, this campaign asks: what happens when you descend too far and the darkness begins descending into you?';
  const overview = `# Abyssal Descent\n\n**Core Premise (2–4 sentences):**\n${premise}\n\n---\n`;
  const parsed = parseOverview(overview, 'abyssal-descent');
  assert.ok(parsed.premise.length <= 500);
  assert.ok(parsed.premise.endsWith('and the only way out is through.'));
  assert.ok(!parsed.premise.includes('Descent, D'));
});

test('a long premise with no sentence end is cut at a whole word', () => {
  const words = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
  const short = shortenPremise(words, 500);
  assert.ok(short.length <= 500);
  assert.ok(short.endsWith('...'));
  const lastWord = short.slice(0, -3).split(' ').pop() ?? '';
  assert.ok(words.split(' ').includes(lastWord));
});

// The level range comes from a line that reads as a level range, not from any two numbers after the
// word "Level" (#2083). The three header shapes below are the ones the bibles use.
test('level range: the labelled Start/Finish line of a full campaign bible', () => {
  const campaign = parseOverview(
    fixture('full-campaign-overview.md'),
    'Completed/Fantasy/the-sunken-meridian',
  );
  assert.equal(campaign.levelRange, '1-8');
});

test('level range: the labelled Start/Finish line of a one-shot bible', () => {
  const campaign = parseOverview(fixture('one-shot-overview.md'), 'Completed/Horror/twelve-bells');
  assert.equal(campaign.levelRange, '3-3');
});

test('level range: a glued finish ("Finish 10–11") keeps the span the bible wrote', () => {
  const campaign = parseOverview(
    '# Abyssal Descent\n\n**Player Level Range:** Start **7** → Finish **10–11**\n',
    'abyssal-descent',
  );
  assert.equal(campaign.levelRange, '7-10-11');
});

test('level range: a bible with no labelled line but a plain "Level Range: 3-5" line', () => {
  for (const line of [
    'Level Range: 3-5',
    '**Level Range:** 3–5',
    '- Levels: 3 to 5',
    'Player Level Range: Levels 3-5',
  ]) {
    const campaign = parseOverview(`# W\n\n${line}\n\nA story.\n`, 'w');
    assert.equal(campaign.levelRange, '3-5', line);
  }
});

test('level range: numbers in prose after the word "Level" are not a range', () => {
  const overview = [
    '# The Veteran',
    '',
    '**Difficulty:** Hard',
    '',
    'A Level 1 hero faces 2 goblins on the road, and a level 7 knight waits at the gate.',
    'Boss: a Level 5 wraith with 3 attacks and 40 hit points.',
    '*A Dark Fantasy campaign for levels 4 through 9*',
  ].join('\n');
  assert.equal(parseOverview(overview, 'the-veteran').levelRange, undefined);
});

test('level range: a bare "Level:" stat line, a reversed span and a zero span are not a range', () => {
  for (const line of ['Level: 3-5', 'Levels: 5-3', 'Level Range: 0-0']) {
    assert.equal(parseOverview(`# W\n\n${line}\n`, 'w').levelRange, undefined, line);
  }
});

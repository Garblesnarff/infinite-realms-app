import { describe, expect, it } from 'vitest';

import { SOURCE_PREMISE, STORED_PREMISE } from './__fixtures__/abyssal-descent-story';
import { collapsedStory, cutAtSentenceEnd, wholePremise } from './campaign-story-preview';

describe('collapsedStory', () => {
  it('leaves a short line whole when it has no sentence end', () => {
    expect(collapsedStory('The lights go out')).toBe('The lights go out');
    expect(collapsedStory('He paused...')).toBe('He paused...');
  });

  it('does not treat Mr. as the end of the story', () => {
    const story = 'Ask Mr. Hale to open the door and keep walking.';
    expect(cutAtSentenceEnd(story)).toBe(story);
    expect(collapsedStory(story)).toBe(story);
  });

  it('drops only the partial word on an 800-character cap', () => {
    const body = `${'cavern '.repeat(114)}ca`;
    expect(body.length).toBeGreaterThanOrEqual(792);
    expect(collapsedStory(`${body}...`)).toBe(`${'cavern '.repeat(114).trimEnd()}…`);
  });
});

describe('wholePremise (#1974)', () => {
  it('ends the stored Abyssal Descent premise at its last whole sentence', () => {
    expect(STORED_PREMISE.endsWith('Inspired by The Descent, D...')).toBe(true);
    const shown = wholePremise(STORED_PREMISE);
    expect(shown.endsWith('and the only way out is through.')).toBe(true);
    expect(SOURCE_PREMISE.startsWith(shown)).toBe(true);
  });

  it('cuts a capped premise with no sentence end at a whole word', () => {
    const words = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
    const stored = `${words.slice(0, 497)}...`;
    const shown = wholePremise(stored);
    expect(shown.endsWith('…')).toBe(true);
    const body = shown.slice(0, -1);
    expect(words.startsWith(body)).toBe(true);
    expect(words[body.length]).toBe(' ');
  });

  it('leaves a premise the ingest did not cut as stored', () => {
    expect(wholePremise('He paused...')).toBe('He paused...');
    expect(wholePremise('  A descent into the dark.  ')).toBe('A descent into the dark.');
    expect(wholePremise(SOURCE_PREMISE)).toBe(SOURCE_PREMISE);
  });

  it("shows an author's own long premise that ends in '...' as stored", () => {
    const premise = `${'The well is older than the town. '.repeat(18)}Nobody drinks. It waits...`;
    expect(premise).toHaveLength(620);
    expect(wholePremise(premise)).toBe(premise);
  });
});

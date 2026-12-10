import { describe, expect, it } from 'vitest';

import { collapsedStory, cutAtSentenceEnd } from './campaign-story-preview';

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

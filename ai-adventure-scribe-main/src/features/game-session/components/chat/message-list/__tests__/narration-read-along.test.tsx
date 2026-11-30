import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { NarrationProse, NarrationSegmentsProvider } from '../narration-read-along';

import {
  resetNarrationHighlightForTests,
  setNarrationHighlight,
} from '@/services/voice/narration-highlight';

const covered = {
  text: 'The door opens. Come in.',
  context: {
    narration_segments: [
      { type: 'narration' as const, text: 'The door opens.' },
      { type: 'dialogue' as const, text: 'Come in.' },
    ],
  },
};

describe('narration read-along', () => {
  beforeEach(() => {
    resetNarrationHighlightForTests();
  });

  it('shows every paragraph when the segments are not the whole message', () => {
    render(
      <NarrationSegmentsProvider
        message={{
          text: 'The door opens. Come in.\n\nThis paragraph is not a segment.',
          context: covered.context,
        }}
      >
        <NarrationProse index={0}>
          <p>The door opens. Come in.</p>
        </NarrationProse>
        <NarrationProse index={1}>
          <p>This paragraph is not a segment.</p>
        </NarrationProse>
      </NarrationSegmentsProvider>,
    );

    expect(screen.getByText('The door opens. Come in.')).toBeInTheDocument();
    expect(screen.getByText('This paragraph is not a segment.')).toBeInTheDocument();
  });

  it('renders matching narration segments as spans and marks the one that is speaking', () => {
    render(
      <NarrationSegmentsProvider message={covered}>
        <NarrationProse index={0}>
          <p>The door opens. Come in.</p>
        </NarrationProse>
      </NarrationSegmentsProvider>,
    );

    expect(screen.getByText('The door opens.')).toHaveAttribute('data-narration-segment', '0');
    expect(screen.getByText('Come in.')).toHaveAttribute('data-narration-segment', '1');

    act(() => {
      setNarrationHighlight(1, 'Come in.');
    });

    expect(screen.getByText('Come in.')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByText('The door opens.')).not.toHaveAttribute('aria-current');
  });

  it('formats emphasis and strips an asset tag inside a segment', () => {
    const text = 'The *gate* holds. [ASSET:scene:gate]';
    render(
      <NarrationSegmentsProvider
        message={{
          text,
          context: { narration_segments: [{ type: 'narration' as const, text }] },
        }}
      >
        <NarrationProse index={0}>
          <p>{text}</p>
        </NarrationProse>
      </NarrationSegmentsProvider>,
    );

    expect(screen.getByText('gate').tagName).toBe('EM');
    expect(screen.getByText(/holds/)).toBeInTheDocument();
    expect(screen.queryByText(/ASSET/)).not.toBeInTheDocument();
  });

  it('keeps a plain paragraph when the message has no narration segments', () => {
    render(
      <NarrationProse index={0}>
        <p>The door opens.</p>
      </NarrationProse>,
    );

    expect(screen.getByText('The door opens.').tagName).toBe('P');
  });
});

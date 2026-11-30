import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { NarrationProse, NarrationSegmentsProvider } from '../narration-read-along';

import {
  resetNarrationHighlightForTests,
  setNarrationHighlight,
} from '@/services/voice/narration-highlight';

const message = {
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

  it('renders narration_segments as spans and marks the one that is speaking', () => {
    render(
      <NarrationSegmentsProvider message={message}>
        <NarrationProse index={0}>
          <p>The door opens. Come in.</p>
        </NarrationProse>
        <NarrationProse index={1}>
          <p>This paragraph is not a segment.</p>
        </NarrationProse>
      </NarrationSegmentsProvider>,
    );

    expect(screen.getByText('The door opens.')).toHaveAttribute('data-narration-segment', '0');
    expect(screen.getByText('Come in.')).toHaveAttribute('data-narration-segment', '1');
    expect(screen.queryByText('This paragraph is not a segment.')).not.toBeInTheDocument();

    act(() => {
      setNarrationHighlight(1, 'Come in.');
    });

    expect(screen.getByText('Come in.')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByText('The door opens.')).not.toHaveAttribute('aria-current');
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

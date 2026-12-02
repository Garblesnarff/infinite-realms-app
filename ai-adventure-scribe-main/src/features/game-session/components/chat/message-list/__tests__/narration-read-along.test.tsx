import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { formatNarrative } from '../formatNarrative';
import { NarrationProse, NarrationSegmentsProvider } from '../narration-read-along';
import { narrativeCleaningChangesText } from '../narrative-cleaning';
import { prepareChatDisplayText } from '../prepare-chat-display-text';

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
        shown={'The door opens. Come in.\n\nThis paragraph is not a segment.'}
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
      <NarrationSegmentsProvider message={covered} shown={covered.text}>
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
        shown={text}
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

  it('compares segments to the bubble text, not the raw message', () => {
    const story = 'The door opens. Come in.';
    render(
      <NarrationSegmentsProvider
        shown={story}
        message={{ text: `${story}\n\nA) Leave`, context: covered.context }}
      >
        <NarrationProse index={0}>
          <p>raw message</p>
        </NarrationProse>
      </NarrationSegmentsProvider>,
    );

    expect(screen.getByText('The door opens.')).toHaveAttribute('data-narration-segment', '0');
    expect(screen.queryByText('raw message')).not.toBeInTheDocument();
  });

  it('shows each paragraph once through formatNarrative, and a repeated paragraph once', () => {
    const text = 'The door opens.\n\nCome in.';
    const shown = prepareChatDisplayText(text).text;
    const first = render(
      <NarrationSegmentsProvider
        shown={text}
        message={{
          text,
          context: {
            narration_segments: [
              { type: 'narration' as const, text: 'The door opens.' },
              { type: 'dialogue' as const, text: 'Come in.' },
            ],
          },
        }}
      >
        {formatNarrative(shown).content}
      </NarrationSegmentsProvider>,
    );
    expect(screen.getAllByText('The door opens.')).toHaveLength(1);
    expect(screen.getAllByText('Come in.')).toHaveLength(1);
    first.unmount();

    const repeated = 'The door opens.\n\nThe door opens.';
    render(
      <NarrationSegmentsProvider
        shown={repeated}
        message={{
          text: repeated,
          context: {
            narration_segments: [
              { type: 'narration' as const, text: 'The door opens.' },
              { type: 'narration' as const, text: 'The door opens.' },
            ],
          },
        }}
      >
        {formatNarrative(prepareChatDisplayText(repeated).text).content}
      </NarrationSegmentsProvider>,
    );
    expect(screen.getAllByText('The door opens.')).toHaveLength(1);
  });

  it('keeps the cleaned paragraphs when a segment would show a leaked Selected line', () => {
    const text = 'The door opens.\n\nSelected: the quiet gate\n\nCome in.';
    render(
      <NarrationSegmentsProvider
        shown={text}
        message={{
          text,
          context: {
            narration_segments: [
              { type: 'narration' as const, text: 'The door opens.' },
              { type: 'narration' as const, text: 'Selected: the quiet gate' },
              { type: 'dialogue' as const, text: 'Come in.' },
            ],
          },
        }}
      >
        {formatNarrative(prepareChatDisplayText(text).text).content}
      </NarrationSegmentsProvider>,
    );

    expect(screen.queryByText(/Selected/)).not.toBeInTheDocument();
    expect(screen.getAllByText('The door opens.')).toHaveLength(1);
    expect(screen.getAllByText('Come in.')).toHaveLength(1);
  });

  it('hides a final paragraph that repeats the earlier ones, in the bubble and the gate', () => {
    const text = 'The door opens.\n\nCome in.\n\nThe door opens. Come in.';
    expect(narrativeCleaningChangesText(text)).toBe(true);
    render(
      <NarrationSegmentsProvider
        shown={text}
        message={{
          text,
          context: {
            narration_segments: [
              { type: 'narration' as const, text: 'The door opens.' },
              { type: 'dialogue' as const, text: 'Come in.' },
              { type: 'narration' as const, text: 'The door opens. Come in.' },
            ],
          },
        }}
      >
        {formatNarrative(prepareChatDisplayText(text).text).content}
      </NarrationSegmentsProvider>,
    );
    expect(screen.getAllByText('The door opens.')).toHaveLength(1);
    expect(screen.getAllByText('Come in.')).toHaveLength(1);
    expect(screen.queryByText('The door opens. Come in.')).not.toBeInTheDocument();
  });
});

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { NarrationSpeedControl } from '../NarrationSpeedControl';

import { VOICE_RATE_KEY } from '@/features/settings/voice-preferences';

describe('NarrationSpeedControl', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('writes the same speed key the audio element reads', () => {
    render(<NarrationSpeedControl />);

    expect(screen.getByRole('radio', { name: '1×' })).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByRole('radio', { name: '1.25×' }));

    expect(window.localStorage.getItem(VOICE_RATE_KEY)).toBe('1.25');
    expect(screen.getByRole('radio', { name: '1.25×' })).toHaveAttribute('aria-checked', 'true');
  });
});

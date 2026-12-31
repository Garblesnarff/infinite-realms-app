import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { quotaStatusBody } from '../../../../shared/test-fixtures/story-turns-left-2321';
import { voiceCharsToMinutes } from '../../../../shared/voice-request';
import { LegendNow } from '../LegendNow';

import type { QuotaStatus } from '@/hooks/use-account-billing';

const RESET = '2026-12-27T00:00:00.000Z';
const AT = new Date(RESET).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** The body of the real quota route for a Legend (`story-turns-left-2321.real-db.test.ts`). */
const today = (turns: number, pictures: number, voiceUsed = 0): QuotaStatus => {
  const { quotas } = quotaStatusBody('pro', turns, {
    daily: RESET,
    monthly: '2027-01-01T00:00:00.000Z',
  }) as { quotas: Record<'llm' | 'image' | 'voice', { limit: number }> };
  const left = (limit: number, remaining: number): { [key: string]: number } => ({
    limit,
    remaining,
    used: limit - remaining,
  });
  return {
    resetAt: RESET,
    quotas: {
      llm: left(quotas.llm.limit, turns),
      image: left(quotas.image.limit, pictures),
      voice: left(quotas.voice.limit, quotas.voice.limit - voiceUsed),
    },
  } as unknown as QuotaStatus;
};
const VOICE_LIMIT = today(1, 1).quotas.voice.limit;
const lines = (quota: QuotaStatus | null): (string | null)[] => {
  render(<LegendNow quota={quota} />);
  return screen.getAllByRole('listitem').map((item) => item.textContent);
};

describe('what a Legend has now (#2393)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [25, 1, 'Today: 25 more story turns and 1 more picture.'],
    [1, 2, 'Today: 1 more story turn and 2 more pictures.'],
    [12, 0, `Today: 12 more story turns. You get new pictures at ${AT}.`],
    [0, 2, `Today: 2 more pictures. You get new story turns at ${AT}.`],
    [0, 0, `You have used your story turns and pictures of today. You get new ones at ${AT}.`],
  ])('has the real numbers of today: %i turns, %i pictures', (turns, pictures, words) => {
    expect(lines(today(turns, pictures))[0]).toBe(words);
  });

  it('says where the premium voice is, and the minutes that the usage card shows', () => {
    expect(lines(today(25, 1))[1]).toBe(
      `Press Listen in the story to hear the premium voice. You have ${voiceCharsToMinutes(VOICE_LIMIT)} minutes left this month.`,
    );
  });

  it('does not promise the premium voice when it is used up', () => {
    expect(lines(today(25, 1, VOICE_LIMIT))[1]).toBe(
      'Your premium voice of this month is used. Listen still works, with the standard voice.',
    );
  });

  it('says no number that it does not know, and never "full access to all features"', () => {
    const all = lines(null);
    expect(all).toHaveLength(3);
    expect(all.join(' ')).not.toMatch(/\d|full access/);
  });
});

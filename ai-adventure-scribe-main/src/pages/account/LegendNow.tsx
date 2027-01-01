import React from 'react';

import { voiceMinutesLeft } from '../../../shared/voice-request';

import type { QuotaStatus } from '@/hooks/use-account-billing';

const count = (value: number, one: string): string => `${value} ${one}${value === 1 ? '' : 's'}`;

/** What is left today, from the server's own count. Null when the count is not known. */
function todayLine(quota: QuotaStatus): string | null {
  const { llm, image } = quota.quotas;
  if (llm.limit === -1 || image.limit === -1) return null;
  const turns = `${llm.remaining} more ${llm.remaining === 1 ? 'story turn' : 'story turns'}`;
  const pictures = `${image.remaining} more ${image.remaining === 1 ? 'picture' : 'pictures'}`;
  if (llm.remaining > 0 && image.remaining > 0) return `Today: ${turns} and ${pictures}.`;
  const reset = new Date(quota.resetAt);
  const at = Number.isNaN(reset.getTime())
    ? 'tomorrow'
    : `at ${reset.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  if (llm.remaining > 0) return `Today: ${turns}. You get new pictures ${at}.`;
  if (image.remaining > 0) return `Today: ${pictures}. You get new story turns ${at}.`;
  return `You have used your story turns and pictures of today. You get new ones ${at}.`;
}

function voiceLine(quota: QuotaStatus | null): string {
  const listen = 'Press Listen in the story to hear the premium voice.';
  if (!quota || quota.quotas.voice.limit === -1) return listen;
  const minutes = voiceMinutesLeft(quota.quotas.voice);
  return minutes > 0
    ? `${listen} You have ${count(minutes, 'minute')} left this month.`
    : 'Your premium voice of this month is used. Listen still works, with the standard voice.';
}

/** What a Legend has now (#2393), in place of "full access to all features". */
export const LegendNow: React.FC<{ quota: QuotaStatus | null }> = ({ quota }) => {
  const lines = [
    quota ? todayLine(quota) : null,
    voiceLine(quota),
    'Your heroes can go into every adventure, and you can make your own.',
    'Each session that you end gets a full chronicle, with a picture and a link that you can share.',
  ].filter((line): line is string => line !== null);
  return (
    <ul data-testid="legend-now" className="list-disc space-y-1.5 pl-5 leading-relaxed">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
};

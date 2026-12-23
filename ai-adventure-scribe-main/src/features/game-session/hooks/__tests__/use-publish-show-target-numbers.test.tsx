import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { usePublishShowTargetNumbers } from '../use-publish-show-target-numbers';

import { sessionShowTargetNumbers } from '@/services/combat/session-target-numbers-store';

vi.mock('@/contexts/CampaignContext', () => ({
  useOptionalCampaign: () => ({ state: { campaign: { difficulty_level: 'Hard' } } }),
}));

describe('usePublishShowTargetNumbers (#157)', () => {
  it('is off for its own session on a Hard campaign, and on for any other session', () => {
    window.localStorage.clear();
    renderHook(() => usePublishShowTargetNumbers('session-a'));

    expect(sessionShowTargetNumbers('session-a')).toBe(false);
    expect(sessionShowTargetNumbers('session-b')).toBe(true);
    expect(sessionShowTargetNumbers(undefined)).toBe(true);
  });
});

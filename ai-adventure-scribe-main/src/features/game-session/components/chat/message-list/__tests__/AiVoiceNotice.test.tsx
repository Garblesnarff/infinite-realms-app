import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const authPlan = vi.hoisted(() => ({ plan: null as string | null }));

vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => ({ userPlan: authPlan.plan, userPlanLoading: false }),
}));

import { AiVoiceNotice } from '../AiVoiceNotice';

import {
  AI_VOICE_NOTICE_KEY,
  NARRATION_ENABLED_KEY,
  reloadVoiceModeStatus,
  setKokoroUnavailable,
} from '@/services/voice/voice-mode-store';

describe('AiVoiceNotice', () => {
  beforeEach(() => {
    authPlan.plan = null;
    window.localStorage.clear();
    reloadVoiceModeStatus();
  });

  it('says the voices are AI and names the one-time download', () => {
    render(<AiVoiceNotice />);

    expect(screen.getByText(/These voices are AI/)).toBeInTheDocument();
    expect(screen.getByText(/about 90 MB/)).toBeInTheDocument();
  });

  it('stays dismissed after OK', () => {
    render(<AiVoiceNotice />);
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));

    expect(screen.queryByText(/These voices are AI/)).not.toBeInTheDocument();
    expect(window.localStorage.getItem(AI_VOICE_NOTICE_KEY)).toBe('1');
  });

  it('turns narration off when the player says not now', () => {
    render(<AiVoiceNotice />);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    expect(window.localStorage.getItem(NARRATION_ENABLED_KEY)).toBe('0');
    expect(window.localStorage.getItem(AI_VOICE_NOTICE_KEY)).toBe('1');
    expect(screen.queryByText(/These voices are AI/)).not.toBeInTheDocument();
  });

  it('stays hidden for a Legend account still on premium', () => {
    authPlan.plan = 'pro';
    render(<AiVoiceNotice />);

    expect(screen.queryByText(/These voices are AI/)).not.toBeInTheDocument();
  });

  it('says voice is off when this browser cannot run Kokoro', () => {
    setKokoroUnavailable(true);
    render(<AiVoiceNotice />);

    expect(screen.getByText(/Voice is off on this browser/)).toBeInTheDocument();
    expect(screen.queryByText(/These voices are AI/)).not.toBeInTheDocument();
  });
});

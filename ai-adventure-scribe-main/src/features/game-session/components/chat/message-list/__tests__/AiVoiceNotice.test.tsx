import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const authPlan = vi.hoisted(() => ({
  plan: null as string | null,
  user: undefined as { id: string } | undefined,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => ({
    user: authPlan.user,
    userPlan: authPlan.plan,
    userPlanLoading: false,
  }),
}));

import { AiVoiceNotice } from '../AiVoiceNotice';

import { DEFAULT_TABLE_SETTINGS, writeTableSettings } from '@/features/settings/table-settings';
import {
  AI_NOTICE_DECLINED_KEY,
  AI_VOICE_NOTICE_KEY,
  NARRATION_ENABLED_KEY,
  STANDARD_ENGINE_KEY,
  reloadVoiceModeStatus,
  requestStandardVoiceConsent,
  setKokoroUnavailable,
} from '@/services/voice/voice-mode-store';

/** The first press on Listen, as VoiceContext reports it: nothing sounds before the answer. */
const renderAfterListen = () => {
  render(<AiVoiceNotice />);
  act(() => requestStandardVoiceConsent());
};

describe('AiVoiceNotice', () => {
  beforeEach(() => {
    authPlan.plan = null;
    authPlan.user = undefined;
    window.localStorage.clear();
    window.sessionStorage.clear();
    reloadVoiceModeStatus();
  });

  it('says the voices are AI and names the one-time download', () => {
    renderAfterListen();

    expect(screen.getByText(/These voices are AI/)).toBeInTheDocument();
    expect(screen.getByText(/about 90 MB/)).toBeInTheDocument();
  });

  it('stays dismissed after OK', () => {
    renderAfterListen();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));

    expect(screen.queryByText(/These voices are AI/)).not.toBeInTheDocument();
    expect(window.localStorage.getItem(AI_VOICE_NOTICE_KEY)).toBe('1');
  });

  it('remembers "Not now" for this session only, and stores nothing for good (#1941)', () => {
    renderAfterListen();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    // The old rule wrote the same key as OK and turned narration off for good.
    expect(window.localStorage.getItem(AI_VOICE_NOTICE_KEY)).toBeNull();
    expect(window.localStorage.getItem(NARRATION_ENABLED_KEY)).toBeNull();
    expect(window.sessionStorage.getItem(AI_NOTICE_DECLINED_KEY)).toBe('true');
    expect(screen.queryByText(/These voices are AI/)).not.toBeInTheDocument();

    // A new session (nothing in sessionStorage) shows the notice again at the next Listen.
    window.sessionStorage.clear();
    act(() => reloadVoiceModeStatus());
    act(() => requestStandardVoiceConsent());
    expect(screen.getByText(/These voices are AI/)).toBeInTheDocument();
  });

  it('shows again when a line needs the download after "Not now", and OK ends the decline', () => {
    renderAfterListen();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByText(/These voices are AI/)).not.toBeInTheDocument();

    act(() => requestStandardVoiceConsent());
    expect(screen.getByText(/These voices are AI/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByText(/These voices are AI/)).not.toBeInTheDocument();
    expect(window.localStorage.getItem(AI_VOICE_NOTICE_KEY)).toBe('1');
    expect(window.sessionStorage.getItem(AI_NOTICE_DECLINED_KEY)).toBeNull();
  });

  it('stays hidden for a Legend account still on premium', () => {
    authPlan.plan = 'pro';
    render(<AiVoiceNotice />);

    expect(screen.queryByText(/These voices are AI/)).not.toBeInTheDocument();
  });

  it('takes no room before a voice is wanted, and shows at the first Listen (#2402)', () => {
    const { container } = render(<AiVoiceNotice />);
    expect(container).toBeEmptyDOMElement();
    // Waiting stores no answer for the player.
    expect(window.localStorage.getItem(AI_VOICE_NOTICE_KEY)).toBeNull();

    act(() => requestStandardVoiceConsent());
    expect(screen.getByText(/These voices are AI/)).toBeInTheDocument();
  });

  it('does not wait when auto-play speaks the lines (#2337)', () => {
    authPlan.user = { id: 'player' };
    writeTableSettings('player', { ...DEFAULT_TABLE_SETTINGS, narrationAutoPlay: true });
    render(<AiVoiceNotice />);

    expect(screen.getByText(/These voices are AI/)).toBeInTheDocument();
  });

  it('does not wait on a device that has the voice and no OK (#2337)', () => {
    window.localStorage.setItem(STANDARD_ENGINE_KEY, JSON.stringify('kokoro'));
    reloadVoiceModeStatus();
    render(<AiVoiceNotice />);
    expect(screen.getByText(/These voices are AI/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByText(/These voices are AI/)).not.toBeInTheDocument();
  });

  it('says voice is off when this browser cannot run Kokoro', () => {
    setKokoroUnavailable(true);
    render(<AiVoiceNotice />);

    expect(screen.getByText(/Voice is off on this browser/)).toBeInTheDocument();
    expect(screen.queryByText(/These voices are AI/)).not.toBeInTheDocument();
  });
});

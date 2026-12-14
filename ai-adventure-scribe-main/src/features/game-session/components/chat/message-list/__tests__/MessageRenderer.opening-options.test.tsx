/**
 * #1023: the opening's option buttons render with the opening text. "Illustrate this scene"
 * is a separate control and must not be what reveals them.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageRenderer } from '../MessageRenderer';

import type { ChatMessage } from '@/types/game';

import logger from '@/lib/logger';

const combat = vi.hoisted(() => ({ isInCombat: false, activeEncounter: null as null }));

vi.mock('@/contexts/CombatContext', () => ({
  useCombat: () => ({ state: combat }),
  useOptionalCombat: () => ({ state: combat }),
}));
vi.mock('@/contexts/CampaignAssetsContext', () => ({
  useCampaignAssetsContext: () => ({ getAsset: vi.fn(), assets: [] }),
}));
vi.mock('@/contexts/SceneBackgroundContext', () => ({
  useSceneBackground: () => ({ setSceneBackground: vi.fn() }),
}));
vi.mock('../MessageVoicePlayer', () => ({ MessageVoicePlayer: () => null }));

const SCENE = 'Ines Calado waits at the garden gate, one hand on the latch.';
const OPTIONS = [
  'A. **Ask Ines what she saw**, hear who passed the gate.',
  'B. **Check the gate latch**, see if it was forced.',
  'C. **Step into the garden**, look for tracks.',
  'D. **Call for Clarice**, bring her to the gate.',
] as const;

const openingText = `${SCENE}\n\n${OPTIONS.join('\n')}`;

function renderMessage(
  message: ChatMessage,
  onOptionSelect = vi.fn().mockResolvedValue(undefined),
): ReturnType<typeof render> {
  return render(
    <MessageRenderer
      message={message}
      messageId="dm-opening"
      groupIndex={0}
      msgIndex={0}
      isFirstInGroup
      isLastInGroup
      isPlayer={false}
      isDM
      isCompanion={false}
      expandedMessages={new Set()}
      setExpandedMessages={vi.fn() as never}
      imageByMessage={{}}
      generatingFor={new Set()}
      genErrorByMessage={{}}
      onGenerateScene={vi.fn().mockResolvedValue(undefined)}
      onOptionSelect={onOptionSelect}
    />,
  );
}

async function flushOpeningDelay(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe('MessageRenderer opening options (#1023)', () => {
  beforeEach(() => {
    combat.isInCombat = false;
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('shows only the first three opening buttons with the scene text and the scene-art control, without a click', async () => {
    const log = vi.spyOn(logger, 'info');
    renderMessage({
      text: openingText,
      sender: 'dm',
      context: { initialGreeting: true, noActionOptions: false },
    });

    expect(screen.getByText(SCENE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Illustrate this scene' })).toBeInTheDocument();

    await flushOpeningDelay();

    expect(screen.getByRole('button', { name: /Ask Ines what she saw/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Check the gate latch/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Step into the garden/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Call for Clarice/ })).toBeNull();
    expect(log).toHaveBeenCalledWith('[DynamicOptionsSection] Extra story options', { count: 4 });
    expect(screen.queryByRole('status', { name: 'Loading suggested actions' })).toBeNull();
  });

  it.each([
    [
      "Introduce Myself Honestly, tell Emma who you are and that you're here to help protect her child.",
      "Introduce Myself Honestly, tell Emma who I am and that I'm here to help protect her child.",
    ],
    [
      'Read it silently, taking in every word with your eyes…',
      'Read it silently, taking in every word with my eyes…',
    ],
    ['plant your feet…', 'plant my feet…'],
  ])('shows and sends the same first-person choice for %s', async (raw, expected) => {
    const send = vi.fn().mockResolvedValue(undefined);
    const options = [`A. ${raw}`, 'B. Wait here.', 'C. Leave.', 'D. Call for Clarice.'];
    renderMessage(
      { text: SCENE, sender: 'dm', context: { initial_greeting: true, actionOptions: options } },
      send,
    );
    await flushOpeningDelay();
    expect(screen.queryByText('Call for Clarice.')).toBeNull();
    await act(async () => fireEvent.click(screen.getByText(expected)));
    expect(send).toHaveBeenCalledWith(expected);
  });

  it('converts the visible title and description of inline options', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    renderMessage(
      {
        text: `${SCENE}\n\nA. **Plant your feet**, keep Ines behind you.\nB. **Leave**, go home.`,
        sender: 'dm',
        context: { initialGreeting: true },
      },
      send,
    );
    await flushOpeningDelay();
    expect(screen.getByText('keep Ines behind me.')).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByText('Plant my feet')));
    expect(send).toHaveBeenCalledWith('Plant my feet, keep Ines behind me.');
  });

  it('shows the same buttons when the reloaded row only has initial_greeting', async () => {
    renderMessage({
      text: openingText,
      sender: 'dm',
      context: { initial_greeting: true },
    });

    await flushOpeningDelay();

    expect(screen.getByRole('button', { name: /Ask Ines what she saw/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Illustrate this scene' })).toBeInTheDocument();
  });

  it('keeps a later narration on the roleplay delay', async () => {
    renderMessage({
      text: openingText,
      sender: 'dm',
      context: { noActionOptions: false },
    });

    await flushOpeningDelay();
    expect(screen.queryByRole('button', { name: /Ask Ines what she saw/ })).toBeNull();
    expect(screen.getByRole('status', { name: 'Loading suggested actions' })).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9999);
    });
    expect(screen.queryByRole('button', { name: /Ask Ines what she saw/ })).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByRole('button', { name: /Ask Ines what she saw/ })).toBeInTheDocument();
  });
});

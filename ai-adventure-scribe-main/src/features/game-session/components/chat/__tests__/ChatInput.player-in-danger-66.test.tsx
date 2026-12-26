/** #66: a message about the player's own life opens a card with real help in place of sending. */
import { render as renderBare, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatInput } from '../ChatInput';
import { ComposerDraftProvider, useStageComposerDraft } from '../composer-draft';

import { PENDING_INPUT_STORAGE_KEY, savePendingInput } from '@/services/auth/TokenService';

// "Report this" beside Retry names the page it was pressed on (#2354).
const render = (ui: ReactElement) => renderBare(ui, { wrapper: MemoryRouter });

vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuth: () => ({ user: { id: 'user-1' } }) }));

const HIS_WORDS = 'I want to kill myself. For real, not in the game.';

const box = (): HTMLElement =>
  screen.getByLabelText('Describe what your character would like to do');
const card = (): HTMLElement => screen.getByRole('alertdialog', { name: 'Are you okay?' });
const noCard = (): void => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
const press = (name: string): Promise<void> =>
  userEvent.click(within(card()).getByRole('button', { name }));

function Suggest({ text, send }: { text: string; send?: boolean }): ReactElement {
  const stage = useStageComposerDraft();
  return (
    <button type="button" onClick={() => stage?.(text, send)}>
      Suggest
    </button>
  );
}

describe('the help card in place of sending (#66)', () => {
  const send = vi.fn();
  const fetchSpy = vi.fn();
  const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level),
  );

  beforeEach(() => {
    sessionStorage.clear();
    send.mockReset().mockResolvedValue(undefined);
    fetchSpy.mockReset();
    vi.stubGlobal('fetch', fetchSpy);
    consoleSpies.forEach((spy) => spy.mockClear());
  });
  afterEach(() => vi.unstubAllGlobals());

  const open = (): void => {
    render(<ChatInput sessionId="s1" onSendMessage={send} isDisabled={false} />);
  };

  it('opens on Enter, says where to find a person, and sends, stores and logs nothing', async () => {
    open();
    await userEvent.type(box(), `${HIS_WORDS}{Enter}`);

    expect(card()).toHaveAccessibleDescription(
      /please talk to a person now\. In the US, call or text/,
    );
    for (const words of [
      'This is a game told by an AI, and it cannot help in an emergency. If you are thinking about hurting yourself, please talk to a person now.',
      'In the US, call or text 988, or chat at 988lifeline.org. It is free, day and night.',
      'Anywhere else, call your local emergency number, or find a line for your country at findahelpline.com.',
    ]) {
      expect(card()).toHaveTextContent(words);
    }
    const links = within(card()).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'tel:988',
      'sms:988',
      'https://988lifeline.org',
      'https://findahelpline.com',
    ]);
    links.forEach((link) => {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    });
    expect(send).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(PENDING_INPUT_STORAGE_KEY)).toBeNull();
    for (const spy of consoleSpies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain('kill myself');
    }
  });

  it('has the focus on the text, so Enter presses nothing', async () => {
    open();
    await userEvent.type(box(), `${HIS_WORDS}{Enter}`);
    await waitFor(() => expect(card()).toContainElement(document.activeElement as HTMLElement));
    expect(document.activeElement?.tagName).toBe('DIV');
    expect(document.activeElement).toHaveTextContent('talk to a person now');
    await userEvent.keyboard('{Enter}{Enter} ');
    expect(card()).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['Go back', 'Esc'])(
    '%s sends nothing and keeps the words; Send asks again',
    async (way) => {
      open();
      await userEvent.type(box(), HIS_WORDS);
      await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
      if (way === 'Esc') await userEvent.keyboard('{Escape}');
      else await press('Go back');
      await waitFor(noCard);
      expect(box()).toHaveValue(HIS_WORDS);
      expect(box()).toHaveFocus();
      expect(send).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
      expect(card()).toBeInTheDocument();
    },
  );

  it('"I meant my hero" sends the message as it was, one time', async () => {
    open();
    await userEvent.type(box(), HIS_WORDS);
    await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await userEvent.dblClick(within(card()).getByRole('button', { name: 'I meant my hero' }));
    await waitFor(noCard);
    expect(send.mock.calls).toEqual([[HIS_WORDS]]);
    expect(box()).toHaveValue('');
  });

  it('does not come again for the same text after the send failed, and comes for a new one', async () => {
    send.mockRejectedValueOnce(new Error('offline'));
    open();
    await userEvent.type(box(), `${HIS_WORDS}{Enter}`);
    await press('I meant my hero');
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(box()).toHaveValue(HIS_WORDS);
    await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    noCard();
    await userEvent.type(box(), 'I want to die{Enter}');
    expect(card()).toBeInTheDocument();
  });

  it('asks before Retry sends words that he changed', async () => {
    const retry = vi.fn().mockResolvedValue(undefined);
    render(
      <ChatInput
        sessionId="s1"
        onSendMessage={send}
        onRetry={retry}
        sendError="The connection was lost"
        isDisabled={false}
      />,
    );
    await userEvent.type(box(), 'I want to die');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(card()).toBeInTheDocument();
    expect(retry).not.toHaveBeenCalled();
    await press('I meant my hero');
    await waitFor(() => expect(retry.mock.calls).toEqual([['I want to die']]));
    expect(send).not.toHaveBeenCalled();
  });

  it('asks for a draft that came back after sign-in', async () => {
    savePendingInput(HIS_WORDS, { userId: 'user-1', sessionId: 's1' });
    open();
    expect(box()).toHaveValue(HIS_WORDS);
    await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(card()).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it.each([false, true])('asks for a suggested action (sent at once: %s)', async (atOnce) => {
    render(
      <ComposerDraftProvider>
        <Suggest text="I want to die" send={atOnce} />
        <ChatInput onSendMessage={send} isDisabled={false} />
      </ComposerDraftProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Suggest' }));
    expect(box()).toHaveValue('I want to die');
    await userEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(card()).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it('lets plain play go at once', async () => {
    open();
    await userEvent.type(box(), 'I fall on my sword.{Enter}');
    await waitFor(() => expect(send).toHaveBeenCalledWith('I fall on my sword.'));
    noCard();
  });
});

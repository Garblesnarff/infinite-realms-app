/** #2179: a draft that asks for a send goes once, and waits in the box while the composer cannot send. */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { ChatInput } from '../ChatInput';
import { ComposerDraftProvider, useStageComposerDraft } from '../composer-draft';

function Travel(): ReactElement {
  const stage = useStageComposerDraft()!;
  return (
    <button type="button" onClick={() => stage('I travel to Barrow Gate.', true)}>
      Travel
    </button>
  );
}

const box = (): HTMLElement =>
  screen.getByRole('textbox', { name: 'Describe what your character would like to do' });

function renderComposer(isDisabled: boolean) {
  const onSendMessage = vi.fn().mockResolvedValue(undefined);
  const tree = (disabled: boolean): ReactElement => (
    <StrictMode>
      <ComposerDraftProvider>
        <Travel />
        <ChatInput onSendMessage={onSendMessage} isDisabled={disabled} />
      </ComposerDraftProvider>
    </StrictMode>
  );
  const view = render(tree(isDisabled));
  return { onSendMessage, setDisabled: (next: boolean) => view.rerender(tree(next)) };
}

describe('a travel draft (#2179)', () => {
  it('sends once', async () => {
    const { onSendMessage } = renderComposer(false);
    await userEvent.click(screen.getByRole('button', { name: 'Travel' }));
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledWith('I travel to Barrow Gate.'));
    expect(onSendMessage).toHaveBeenCalledTimes(1);
    expect(box()).toHaveValue('');
  });

  it('waits in the box while a reply is coming, and does not send itself later', async () => {
    const { onSendMessage, setDisabled } = renderComposer(true);
    await userEvent.click(screen.getByRole('button', { name: 'Travel' }));
    expect(box()).toHaveValue('I travel to Barrow Gate.');
    setDisabled(false);
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it('does not send a draft that waited, when the composer is mounted again', async () => {
    const onSendMessage = vi.fn().mockResolvedValue(undefined);
    const tree = (mount: number, disabled: boolean): ReactElement => (
      <ComposerDraftProvider>
        <Travel />
        <ChatInput key={mount} onSendMessage={onSendMessage} isDisabled={disabled} />
      </ComposerDraftProvider>
    );
    const view = render(tree(1, true));
    await userEvent.click(screen.getByRole('button', { name: 'Travel' }));
    view.rerender(tree(2, false));
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it('drops a travel line staged while no composer was on screen', async () => {
    const onSendMessage = vi.fn().mockResolvedValue(undefined);
    // The dying and stable panels stand where the composer was (DyingComposerSlot).
    const tree = (composer: boolean): ReactElement => (
      <StrictMode>
        <ComposerDraftProvider>
          <Travel />
          {composer && <ChatInput onSendMessage={onSendMessage} isDisabled={false} />}
        </ComposerDraftProvider>
      </StrictMode>
    );
    const view = render(tree(false));
    await userEvent.click(screen.getByRole('button', { name: 'Travel' }));
    view.rerender(tree(true));

    expect(box()).toHaveValue('');
    expect(onSendMessage).not.toHaveBeenCalled();
    // A new request from the same map still goes.
    await userEvent.click(screen.getByRole('button', { name: 'Travel' }));
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(1));
  });

  it('goes under what the player typed while a reply is coming', async () => {
    const { setDisabled } = renderComposer(false);
    await userEvent.type(box(), 'I wave first.');
    setDisabled(true);
    await userEvent.click(screen.getByRole('button', { name: 'Travel' }));
    await userEvent.click(screen.getByRole('button', { name: 'Travel' }));
    expect(box()).toHaveValue('I wave first.\nI travel to Barrow Gate.');
  });

  it('puts the line back in the box when the send fails', async () => {
    const { onSendMessage } = renderComposer(false);
    onSendMessage.mockRejectedValueOnce(new Error('send failed'));
    await userEvent.click(screen.getByRole('button', { name: 'Travel' }));
    await waitFor(() => expect(box()).toHaveValue('I travel to Barrow Gate.'));
  });
});

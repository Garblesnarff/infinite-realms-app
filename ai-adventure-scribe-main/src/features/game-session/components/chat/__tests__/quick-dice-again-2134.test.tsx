import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatInput } from '../ChatInput';

const dice = () => screen.getByRole('button', { name: /quick dice roll/i });
const send = () => screen.getByRole('button', { name: /send/i });

describe('the quick-dice button (#2134)', () => {
  beforeEach(() => sessionStorage.clear());

  it('offers the last roll again, so a second d100 needs no typing', async () => {
    const user = userEvent.setup();
    const onSendMessage = vi.fn().mockResolvedValue(undefined);
    render(<ChatInput onSendMessage={onSendMessage} isDisabled={false} />);

    await user.click(dice());
    await user.click(send());
    await user.type(screen.getByRole('textbox'), '/roll 1d100');
    await user.click(send());
    expect(dice()).toHaveAccessibleName('Quick dice roll (1d100)');
    await user.click(dice());
    await user.click(send());

    expect(onSendMessage.mock.calls.map(([text]) => text)).toEqual([
      '/roll 1d20',
      '/roll 1d100',
      '/roll 1d100',
    ]);
  });

  it.each(['I open the door.', '/roll', '/roll 1d100 "', '/roll banana', '/roll 0d6'])(
    'keeps 1d20 after %s',
    async (words) => {
      const user = userEvent.setup();
      render(<ChatInput onSendMessage={vi.fn().mockResolvedValue(undefined)} isDisabled={false} />);
      await user.type(screen.getByRole('textbox'), words);
      await user.click(send());
      expect(dice()).toHaveAccessibleName('Quick dice roll (1d20)');
    },
  );
});

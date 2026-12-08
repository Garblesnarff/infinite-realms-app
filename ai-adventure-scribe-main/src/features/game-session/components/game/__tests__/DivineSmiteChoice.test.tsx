import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { DivineSmiteChoice } from '../DivineSmiteChoice';

describe('DivineSmiteChoice', () => {
  it('offers only available slots and allows keyboard selection or decline', async () => {
    const user = userEvent.setup();
    const onChoose = vi.fn();
    render(<DivineSmiteChoice slotLevels={[1, 3]} onChoose={onChoose} />);

    const first = screen.getByRole('button', { name: 'Level 1 slot' });
    const third = screen.getByRole('button', { name: 'Level 3 slot' });
    const decline = screen.getByRole('button', { name: 'No smite' });
    expect(screen.queryByRole('button', { name: 'Level 2 slot' })).toBeNull();
    for (const button of [first, third, decline]) {
      expect(button).toHaveClass('min-h-11', 'min-w-11');
    }

    await user.tab();
    expect(first).toHaveFocus();
    await user.tab();
    expect(third).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onChoose).toHaveBeenLastCalledWith(3);
    await user.tab();
    expect(decline).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onChoose).toHaveBeenLastCalledWith();
  });
});

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import ExperienceManager from '../ExperienceManager';

import type { Character } from '@/types/character';

import { TooltipProvider } from '@/components/ui/tooltip';

const render4 = (extra: Partial<Character> = {}) =>
  render(
    <ExperienceManager
      character={
        {
          id: 'char-1',
          level: 4,
          experience: 11100,
          class: { name: 'Fighter' },
          ...extra,
        } as unknown as Character
      }
      onUpdate={vi.fn()}
    />,
    { wrapper: TooltipProvider },
  );

describe('Level Up on the Advancement tab (#2213)', () => {
  it('offers the button to a one-class hero', () => {
    render4();
    expect(screen.getByRole('button', { name: 'Level Up to 5' })).toBeInTheDocument();
  });

  it('gives the reason, not the button, to a hero with two classes', () => {
    render4({
      classLevels: [{ className: 'Fighter' }, { className: 'Wizard' }],
    } as unknown as Partial<Character>);
    expect(screen.queryByRole('button', { name: 'Level Up to 5' })).not.toBeInTheDocument();
    expect(screen.getByText(/levels up one class at a time/)).toBeInTheDocument();
  });
});

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { HeroNameField } from '../HeroNameField';

import { checkHeroName } from '@/data/hero-names';

const longName = 'Orsolya of the Ninth Lantern, Keeper of Ash';
const field = (value: string) => (
  <HeroNameField
    hero={{ id: 'h1', name: longName, race: 'Human' }}
    value={value}
    onChange={() => undefined}
    check={checkHeroName(value, longName)}
  />
);

describe('a long hero name at the rename field (#2136)', () => {
  it('is in a line that can wrap, not in the placeholder, and describes the field', () => {
    const { rerender } = render(field(''));
    const input = screen.getByLabelText('Name your hero');
    expect(input.getAttribute('placeholder')).not.toContain('Orsolya');
    expect(screen.getByText(`Leave empty to keep "${longName}".`)).toBeInTheDocument();
    expect(input).toHaveAccessibleDescription(`Leave empty to keep "${longName}".`);

    // A refused name keeps the line and adds its reason.
    rerender(field('<b>'));
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(/^Leave empty to keep .+\. .+/);
  });
});

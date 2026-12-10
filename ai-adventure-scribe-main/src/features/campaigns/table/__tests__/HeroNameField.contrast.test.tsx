import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { HeroNameField, HERO_NAME_FIELD_COLORS } from '../HeroNameField';

import { checkHeroName } from '@/data/hero-names';

function contrast(hexA: string, hexB: string): number {
  const channel = (hex: string, shift: number): number => {
    const value = (parseInt(hex.slice(1), 16) >> shift) & 255;
    const unit = value / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (hex: string): number =>
    0.2126 * channel(hex, 16) + 0.7152 * channel(hex, 8) + 0.0722 * channel(hex, 0);
  const lighter = Math.max(luminance(hexA), luminance(hexB));
  const darker = Math.min(luminance(hexA), luminance(hexB));
  return (lighter + 0.05) / (darker + 0.05);
}

describe('HeroNameField placeholder contrast (#1974)', () => {
  it('paints the placeholder and the typed text on an opaque field at WCAG AA', () => {
    render(
      <HeroNameField
        hero={{ id: 'bram', name: 'Bram', race: 'Human' }}
        value=""
        onChange={() => undefined}
        check={checkHeroName('', 'Bram')}
      />,
    );
    const input = screen.getByRole('textbox', { name: 'Name your hero' });
    expect(input).toHaveAttribute('placeholder', 'Leave empty to keep "Bram"');
    expect(input.className).toContain(`placeholder:text-[${HERO_NAME_FIELD_COLORS.placeholder}]`);
    expect(input).toHaveStyle({
      backgroundColor: HERO_NAME_FIELD_COLORS.background,
      color: HERO_NAME_FIELD_COLORS.text,
    });
    expect(
      contrast(HERO_NAME_FIELD_COLORS.background, HERO_NAME_FIELD_COLORS.placeholder),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(HERO_NAME_FIELD_COLORS.background, HERO_NAME_FIELD_COLORS.text),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

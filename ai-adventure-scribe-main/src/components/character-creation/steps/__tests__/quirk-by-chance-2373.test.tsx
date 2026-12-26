import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import CharacterEnhancements from '../CharacterEnhancements';

import type { Character } from '@/types/character';

import { CharacterProvider, useCharacter } from '@/contexts/CharacterContext';

// #2373: "AI-Generated Quirk" asked no AI; it picks one of five sentences, and says so now.
let hero: Character;
const Spy = (): null => {
  hero = useCharacter().state.character as Character;
  return null;
};

describe('the quirk that is picked by chance (#2373)', () => {
  it('says what it does, picks at once, and gives another at each press', () => {
    render(
      <CharacterProvider initialCharacter={{ name: 'Mira' }}>
        <Spy />
        <CharacterEnhancements />
      </CharacterProvider>,
    );
    expect(document.body.textContent).not.toMatch(/AI-Generated|Generate with AI/);
    expect(screen.getByText('Quirk by Chance')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Pick one by chance' }));
    let last = hero.enhancementSelections?.[0]?.value;
    expect(last).toEqual(expect.any(String));
    expect(hero.enhancementSelections?.[0]?.aiGenerated).toBeUndefined();
    for (let press = 0; press < 8; press += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Pick another by chance' }));
      const next = hero.enhancementSelections?.[0]?.value;
      expect(next).not.toBe(last);
      last = next;
    }
    expect(hero.enhancementSelections).toHaveLength(1);
  });
});

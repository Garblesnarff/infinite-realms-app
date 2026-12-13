import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import fixture from '../../../../../shared/test-fixtures/background-gaming-cards.json';
import BackgroundSelection from '../BackgroundSelection';

import type { Character } from '@/types/character';

import { CharacterProvider, useCharacter } from '@/contexts/CharacterContext';
import { rogue } from '@/data/classes/rogue';
import { mapWizardEquipmentToInventory } from '@/hooks/use-character-save';
import { transformCharacterForStorage } from '@/types/character';
import { transformCharacterData } from '@/utils/character/data-transformers';
import { calculateRollWithBreakdown } from '@/utils/character/roll-breakdown';
import { transformEquipmentForStorage } from '@/utils/characterTransformations';

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/use-auto-scroll', () => ({
  useAutoScroll: () => ({ scrollToNavigation: vi.fn() }),
}));
let character: Character;
function Probe() {
  character = useCharacter().state.character as Character;
  return null;
}
describe('BackgroundSelection save path (#1974)', () => {
  it.each([
    { rogueClass: rogue, tool: "Thieves' tools" },
    { rogueClass: { ...rogue, toolProficiencies: ["Thieves' Tools"] }, tool: "Thieves' Tools" },
  ])('saves the Rogue and Criminal tool once for $tool', ({ rogueClass, tool }) => {
    render(
      <CharacterProvider initialCharacter={{ class: rogueClass }}>
        <Probe />
        <BackgroundSelection />
      </CharacterProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Select Criminal background' }));
    expect(transformCharacterForStorage(character).tool_proficiencies).toBe(
      `${tool},One type of gaming set`,
    );
    fireEvent.change(screen.getByLabelText('Background gaming set'), {
      target: { value: 'Gaming set (cards)' },
    });
    expect(transformCharacterForStorage(character).tool_proficiencies).toBe(
      `${tool},Gaming set (cards)`,
    );
  });
});

describe('#893 concrete background gaming choice', () => {
  it('keeps the selected choice on remount and serializes the exact creation equipment', () => {
    function Harness({ show = true }) {
      return (
        <CharacterProvider>
          <Probe />
          {show && <BackgroundSelection />}
        </CharacterProvider>
      );
    }
    const { rerender } = render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Select Criminal background' }));
    fireEvent.change(screen.getByLabelText('Background gaming set'), {
      target: { value: 'Gaming set (cards)' },
    });
    expect(character.toolProficiencies).toEqual(["Thieves' tools", 'Gaming set (cards)']);
    const equipment = transformEquipmentForStorage(
      {
        ...character,
        equipment: ['Dice set'],
        inventory: mapWizardEquipmentToInventory({ ...character, equipment: ['Dice set'] }),
      },
      '00000000-0000-0000-0000-000000000000',
    );
    expect(equipment).toEqual(fixture.equipment);
    expect(character.toolProficiencies?.join(',')).toBe(fixture.tool_proficiencies);
    rerender(<Harness show={false} />);
    rerender(<Harness />);
    expect(screen.getByLabelText('Background gaming set')).toHaveValue('Gaming set (cards)');
  });
  it('grants only cards even with both sets, and retains proficiency after removal', () => {
    for (const inventory of [
      [],
      [
        { itemId: 'deck-of-cards', quantity: 1 },
        { itemId: 'dice-set', quantity: 1 },
      ],
    ]) {
      const saved = {
        ...transformCharacterData(
          { ...fixture, id: 'saved' } as unknown as Parameters<typeof transformCharacterData>[0],
          null,
          [],
        ),
        id: 'saved',
        level: 1,
        inventory,
        abilityScores: { charisma: { score: 14, modifier: 2 } },
      } as unknown as Character;
      expect(
        calculateRollWithBreakdown(saved, 'check', 'charisma', 'Gaming set (cards)').isProficient,
      ).toBe(true);
      expect(
        calculateRollWithBreakdown(saved, 'check', 'charisma', 'Gaming set (dice)').isProficient,
      ).toBe(false);
      expect(mapWizardEquipmentToInventory(saved)).toEqual(inventory);
    }
  });
});

describe('#944 switching backgrounds clears the gaming choice', () => {
  it('drops a chosen gaming set when another background is selected, and restores the placeholder on return', () => {
    function Harness() {
      return (
        <CharacterProvider>
          <Probe />
          <BackgroundSelection />
        </CharacterProvider>
      );
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Select Criminal background' }));
    fireEvent.change(screen.getByLabelText('Background gaming set'), {
      target: { value: 'Gaming set (cards)' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Select Acolyte background' }));
    expect(screen.queryByLabelText('Background gaming set')).toBeNull();
    expect(character.toolProficiencies).not.toContain('Gaming set (cards)');
    fireEvent.click(screen.getByRole('button', { name: 'Select Criminal background' }));
    expect(screen.getByLabelText('Background gaming set')).toHaveValue('');
    expect(character.background?.toolProficiencies).toContain('One type of gaming set');
  });
});

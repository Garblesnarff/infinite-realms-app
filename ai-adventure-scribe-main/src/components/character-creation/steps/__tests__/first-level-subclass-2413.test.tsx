import { render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SRD_SUBCLASSES } from '../../../../../shared/level-up-choices';
import { WIZARD_SUBCLASS_FEATURES } from '../../../../../shared/test-fixtures/first-level-subclass-2413';
import ClassFeatureSelection from '../ClassFeatureSelection';

import { cleric } from '@/data/classes/cleric';
import { sorcerer } from '@/data/classes/sorcerer';
import { warlock } from '@/data/classes/warlock';

const dispatch = vi.fn();
const toast = vi.fn();
let chosen = cleric;

vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: () => ({ state: { character: { class: chosen } }, dispatch }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/hooks/use-auto-scroll', () => ({
  useAutoScroll: () => ({ scrollToNavigation: vi.fn() }),
}));

afterEach(() => vi.clearAllMocks());

describe('the subclass of a level-1 hero (#2413)', () => {
  it.each([cleric, sorcerer, warlock])(
    '$name: one subclass, taken without a press',
    (characterClass) => {
      chosen = characterClass;
      render(<ClassFeatureSelection />);

      const name = SRD_SUBCLASSES[characterClass.name];
      expect(screen.queryAllByRole('radio')).toHaveLength(0);
      expect(screen.getByText(name)).toBeTruthy();
      expect(screen.queryByText(/Choose|Select/)).toBeNull();
      const stored = dispatch.mock.calls[0][0].payload.classFeatures;
      expect(stored).toMatchObject(
        WIZARD_SUBCLASS_FEATURES[characterClass.name as keyof typeof WIZARD_SUBCLASS_FEATURES],
      );
      expect(toast).not.toHaveBeenCalled();
    },
  );
});

/** #2383: the tab "1st Level" told a Cleric that he learns none; the next step lets him prepare them. */
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import SpellSelectionTabs from '../SpellSelectionTabs';

import { cleric } from '@/data/classes/cleric';
import { druid } from '@/data/classes/druid';
import { getSpellcastingInfo } from '@/utils/spell-validation/spellcasting-info';

const NEXT = 'Your class prepares its 1st level spells. You choose them in the next step.';

const open = (info: ReturnType<typeof getSpellcastingInfo>): void => {
  render(
    <SpellSelectionTabs
      activeTab="spells"
      onTabChange={vi.fn()}
      character={null}
      spellcastingInfo={info}
      totalRacialCantrips={0}
      selectedCantrips={[]}
      selectedSpells={[]}
      selectedBonusCantrips={[]}
      filteredCantrips={[]}
      filteredSpells={[]}
      bonusCantripOptions={[]}
      racialSpells={{ cantrips: [], spells: [], bonusCantrips: 0 } as never}
      hasRacialSpells={false}
      toggleCantrip={vi.fn()}
      toggleSpell={vi.fn()}
      toggleBonusCantrip={vi.fn()}
    />,
  );
};

it.each([cleric, druid])('$name: the spells come in the next step', (characterClass) => {
  open(getSpellcastingInfo(characterClass, 1));
  expect(screen.getByText(NEXT)).toBeInTheDocument();
  expect(screen.queryByText(/doesn't learn 1st level spells/)).toBeNull();
});

it('a class without spells keeps its words', () => {
  open(null);
  expect(screen.getByText(/doesn't learn 1st level spells/)).toBeInTheDocument();
  expect(screen.queryByText(NEXT)).toBeNull();
});

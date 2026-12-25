import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { FeatureSection } from '../FeatureSection';

import type { Character } from '@/types/character';
import type { ClassFeature } from '@/types/combat';

import { InCombatFlagContext } from '@/contexts/in-combat-flag';
import { SheetHitPointsContext } from '@/contexts/sheet-hit-points';
import { CLASS_FEATURES_MAP } from '@/utils/character/class-definitions';
import { getClassFeatures } from '@/utils/classFeatures';

const paladin = { class: { name: 'Paladin' } } as unknown as Character;

const layOnHands = {
  id: 'lay-on-hands',
  name: 'lay_on_hands',
  displayName: 'Lay on Hands',
  description: 'A pool of healing power.',
  level: 1,
  currentUses: 12,
  maxUses: 15,
} as unknown as ClassFeature;

const secondWind = {
  id: 'second-wind',
  name: 'second_wind',
  displayName: 'Second Wind',
  description: 'Regain hit points as a bonus action.',
  level: 1,
  currentUses: 1,
  maxUses: 1,
} as unknown as ClassFeature;

/** #1618: Lay on Hands spends through its own control; the generic Use Feature button must not offer it. */
describe('FeatureSection Lay on Hands row (#1618)', () => {
  it('shows no generic Use Feature button on the Lay on Hands row', () => {
    const onUseSecondWind = vi.fn();
    render(
      <FeatureSection
        character={paladin}
        classFeatures={[layOnHands]}
        onUseSecondWind={onUseSecondWind}
      />,
    );

    const row = screen.getByText('Lay on Hands').closest('div.border-l-4') as HTMLElement;
    expect(within(row).queryByRole('button', { name: /use feature/i })).toBeNull();
  });

  // #2261: on each of these the button took a use (or a slot) and gave nothing.
  it.each([
    ['Barbarian', 'rage', 'In a fight, choose Rage under More.'],
    ['Fighter', 'action_surge', 'In a fight, choose Action Surge under More.'],
    ['Paladin', 'divine_sense', /type "I use Divine Sense" in the chat/],
    ['Paladin', 'divine_smite', /the game asks you after a hit/],
    ['Paladin', 'channel_divinity', /Say in the chat how you use it.*It takes no use\./],
    ['Cleric', 'channel_divinity', /Say in the chat how you use it.*It takes no use\./],
    ['Druid', 'wild_shape', /Say in the chat how you use it.*It takes no use\./],
    ['Bard', 'bardic_inspiration', /Say in the chat how you use it.*It takes no use\./],
    ['Monk', 'ki', /Say in the chat how you use it.*It takes no ki\./],
  ])('%s %s has no button, and one line says how to use it', (className, name, line) => {
    const defined = getClassFeatures(className, 5).find((feature) => feature.name === name)!;
    render(
      <FeatureSection
        character={{ class: { name: className } } as unknown as Character}
        classFeatures={[{ ...defined, currentUses: 1, maxUses: 1 }]}
        onUseSecondWind={vi.fn()}
      />,
    );
    expect(screen.getByText(line)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('gives a button to Second Wind only, in every class at level 20', () => {
    for (const className of Object.keys(CLASS_FEATURES_MAP)) {
      const classFeatures = getClassFeatures(className, 20).map((feature) => ({
        ...feature,
        currentUses: 1,
        maxUses: 1,
      }));
      const view = render(
        <FeatureSection
          character={{ class: { name: className } } as unknown as Character}
          classFeatures={classFeatures}
          onUseSecondWind={vi.fn()}
        />,
      );
      expect(screen.queryAllByRole('button')).toHaveLength(className === 'fighter' ? 1 : 0);
      view.unmount();
    }
  });

  it('keeps the Use Feature button on Second Wind while a use is left', () => {
    const onUseSecondWind = vi.fn();
    render(
      <FeatureSection
        character={paladin}
        classFeatures={[layOnHands, secondWind]}
        onUseSecondWind={onUseSecondWind}
      />,
    );

    const row = screen.getByText('Second Wind').closest('div.border-l-4') as HTMLElement;
    expect(within(row).getByRole('button', { name: /use feature/i })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /use feature/i })).toHaveLength(1);
  });
});

// #1679: Second Wind is refused at full HP and in a fight, so its button is disabled with the
// reason as its description, as Heal self is (#1658). Hurt out of combat it stays enabled.
describe('FeatureSection Second Wind refusals (#1679)', () => {
  it('disables Use Feature at full HP and says why', () => {
    render(
      <SheetHitPointsContext.Provider value={{ current: 12, maximum: 12 }}>
        <FeatureSection
          character={paladin}
          classFeatures={[secondWind]}
          onUseSecondWind={vi.fn()}
        />
      </SheetHitPointsContext.Provider>,
    );

    const button = screen.getByRole('button', { name: /use feature/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('You are already at full health.');
  });

  it('disables Use Feature in a fight and points to the combat actions', () => {
    render(
      <InCombatFlagContext.Provider value={true}>
        <FeatureSection
          character={paladin}
          classFeatures={[secondWind]}
          onUseSecondWind={vi.fn()}
        />
      </InCombatFlagContext.Provider>,
    );

    const button = screen.getByRole('button', { name: /use feature/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(
      'In combat, use Second Wind from the combat actions.',
    );
  });

  it('leaves Use Feature enabled when the hero is hurt out of combat', () => {
    const onUseSecondWind = vi.fn();
    render(
      <SheetHitPointsContext.Provider value={{ current: 7, maximum: 12 }}>
        <FeatureSection
          character={paladin}
          classFeatures={[secondWind]}
          onUseSecondWind={onUseSecondWind}
        />
      </SheetHitPointsContext.Provider>,
    );

    const button = screen.getByRole('button', { name: /use feature/i });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAccessibleDescription();
  });
});

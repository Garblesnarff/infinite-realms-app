import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import SpellListItem from '../components/SpellListItem';
import { FeatureCategoryCard } from '../FeatureCategoryCard';

import type { CharacterSpellDisplay } from '@/utils/spell-lookup';

describe('sheet feature and spell text (#1974)', () => {
  it('keeps a space between a feature name and the sentence that follows', () => {
    const { container } = render(
      <FeatureCategoryCard
        title="Subclass Features"
        icon={<span aria-hidden="true" />}
        borderColorClass="border-infinite-teal"
        badgeColorClass=""
        badgeLabel={() => 'Warlock'}
        features={[
          {
            name: 'Eldritch Blast',
            description: 'A beam of crackling energy streaks toward a creature within range.',
          },
        ]}
      />,
    );

    expect(container.textContent).toMatch(/Eldritch Blast\s+Warlock\s+A beam/);
    expect(container.textContent).not.toContain('BlastA');
    expect(container.textContent).not.toContain('WarlockA');
  });

  it('keeps a space between a cantrip name and its description', () => {
    const spell = {
      id: 'eldritch-blast',
      name: 'Eldritch Blast',
      level: 0,
      school: 'Evocation',
      casting_time: '1 action',
      range_text: '120 feet',
      components: 'V, S',
      components_verbal: true,
      components_somatic: true,
      components_material: false,
      duration: 'Instantaneous',
      description: 'A beam of crackling energy streaks toward a creature within range.',
      concentration: false,
      ritual: false,
    } as CharacterSpellDisplay;

    const { container } = render(<SpellListItem spell={spell} isCantrip />);

    expect(container.textContent).toContain('Eldritch Blast');
    expect(container.textContent).toContain('A beam');
    expect(container.textContent).not.toContain('BlastA');
    expect(screen.queryByText(/try adjusting your filters/i)).not.toBeInTheDocument();
  });
});

/**
 * #2373: the sheet said "Fey Ancestry / Elf / Fey Ancestry", and its weapon list left out the bow and
 * the sword that the engine counts for a High Elf.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { isWeaponProficient } from '../../../../shared/weapon-proficiency';
import { NO_SRD_TRAIT_LINE, racialTraitLine } from '../trait-lines';

import type { Character } from '@/types/character';

import { wizard } from '@/data/classes/wizard';
import { races } from '@/data/raceOptions';
import { FeaturesProficienciesCard } from '@/features/character/components/sheet/tabs/FeaturesProficienciesCard';
import FeaturesTab from '@/features/character/components/sheet/tabs/FeaturesTab';

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/services/class-features-api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getCharacterClassFeatures: async () => ({ features: [], picks: {} }),
}));

const raceOf = (id: string) => races.find((race) => race.id === id)!;
const heroOf = (raceId: string, subraceId?: string): Character =>
  ({
    name: 'Mira',
    class: wizard,
    level: 1,
    languages: ['Common'],
    race: raceOf(raceId),
    subrace: raceOf(raceId).subraces?.find((one) => one.id === subraceId) ?? null,
  }) as unknown as Character;

/** The races and subraces that the SRD 5.1 has. */
const SRD: [string, string | undefined][] = [
  ['dwarf', 'hill-dwarf'],
  ['elf', 'high-elf'],
  ['halfling', 'lightfoot-halfling'],
  ['human', 'standard-human'],
  ['dragonborn', undefined],
  ['gnome', 'rock-gnome'],
  ['half-elf', undefined],
  ['half-orc', undefined],
  ['tiefling', 'standard-tiefling'],
];

describe('racial traits say what they do (#2373)', () => {
  it.each(SRD)('%s, %s: each trait has its own sentence', (raceId, subraceId) => {
    const { race, subrace } = heroOf(raceId, subraceId);
    const traits = [...race!.traits, ...(subrace?.traits ?? [])];
    expect(traits.length).toBeGreaterThan(0);
    for (const trait of traits) {
      const line = racialTraitLine(trait, subrace?.name);
      expect(line, trait).not.toBe(NO_SRD_TRAIT_LINE);
      expect(line, trait).toMatch(/^[A-Z].*\.$/);
      expect(line.length, trait).toBeLessThan(165);
    }
  });

  it.each([
    'Sunlight Sensitivity',
    'Fey Ancestry',
    'Halfling Nimbleness',
    'Stone Camouflage',
    'Savage Attacks',
    'Breath Weapon',
    'Infernal Legacy',
  ])('%s says that a fight has no rule for it yet', (trait) => {
    expect(racialTraitLine(trait)).toMatch(/A fight has no rule for it yet\.$/);
  });

  // #2327: racial-traits-2327.real-db.test.ts proves the traits of the shared table in the engine.
  it.each([
    'Relentless Endurance',
    'Dwarven Toughness',
    'Fleet of Foot',
    'Weapon Training',
    'Hellish Resistance',
    'Fire Resistance',
    'Acid Resistance',
    'Necrotic Resistance',
    'Dwarven Resilience',
    'Stout Resilience',
    'Duergar Resilience',
    'Brave',
    'Gnome Cunning',
    'Magic Resistance',
  ])('%s works in a fight, so it says only what it does', (trait) => {
    expect(racialTraitLine(trait)).not.toMatch(/yet/);
  });

  it.each([
    [1, 2],
    [5, 2],
    [6, 3],
    [10, 3],
    [11, 4],
    [15, 4],
    [16, 5],
  ])('the breath weapon of level %i has %id6', (level, dice) => {
    expect(racialTraitLine('Breath Weapon', null, level)).toContain(` ${dice}d6 damage`);
  });

  it('a Dragonborn reads what his own ancestor gives, or that he has none', () => {
    expect(racialTraitLine('Damage Resistance', 'Green Dragonborn')).toBe(
      'You take half damage from poison.',
    );
    expect(racialTraitLine('Damage Resistance', null)).toMatch(
      /No ancestor is saved for this hero, so it does nothing now\.$/,
    );
  });

  it.each([
    ['Lucky', /that the game rolls for you does not do it yet\.$/],
    ['Poison Immunity', /Only the damage has a rule yet\.$/],
  ])('%s says which part is missing', (trait, words) => {
    expect(racialTraitLine(trait)).toMatch(words);
  });

  it('a trait that the SRD does not have says so', () => {
    expect(racialTraitLine('Fey Step', 'Eladrin')).toBe(NO_SRD_TRAIT_LINE);
  });

  it('a human gets the numbers of his own kind', () => {
    expect(racialTraitLine('Versatile', 'Standard Human')).toMatch(/^Each/);
    expect(racialTraitLine('Versatile', 'Variant Human')).toMatch(/^Two/);
    expect(racialTraitLine('Versatile', 'Custom Lineage')).toMatch(/^One/);
  });

  it('the sheet shows the sentence', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FeaturesTab character={heroOf('elf', 'high-elf')} onUpdate={vi.fn()} />
      </QueryClientProvider>,
    );
    const name = await screen.findByRole('heading', { name: 'Fey Ancestry' });
    expect(
      within(name.parentElement!.parentElement!).getByText(/magic cannot put you to sleep/),
    ).toBeInTheDocument();
  });
});

describe('the weapon list has the training of the race (#2373)', () => {
  it.each([
    ['elf', 'high-elf', ['Longswords', 'Longbows'], 'longbow'],
    ['dwarf', 'hill-dwarf', ['Battleaxes', 'Warhammers'], 'battleaxe'],
  ])('%s: what the engine counts', (raceId, subraceId, names, weapon) => {
    const hero = heroOf(raceId, subraceId);
    expect(
      isWeaponProficient(weapon, {
        className: 'Wizard',
        raceName: hero.race?.name,
        subraceName: hero.subrace?.name,
      }),
    ).toBe(true);
    render(<FeaturesProficienciesCard character={hero} />);
    for (const one of names) expect(screen.getByText(one)).toBeInTheDocument();
  });

  it('another elf has no such training', () => {
    render(<FeaturesProficienciesCard character={heroOf('elf', 'wood-elf')} />);
    expect(screen.queryByText('Longswords')).toBeNull();
    expect(screen.getByText('Daggers')).toBeInTheDocument();
  });
});

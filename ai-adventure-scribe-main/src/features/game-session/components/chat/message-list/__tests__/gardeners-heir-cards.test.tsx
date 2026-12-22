/** #2135: the entity names of The Gardener's Heir, as its chunker writes them. */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { MessageAssetDisplay } from '../MessageAssetDisplay';
import { findNamedNpcs } from '../named-npcs';

import type { CampaignAsset } from '@/hooks/use-campaign-assets';

import { insertAssetTags } from '@/services/ai/asset-processor';
import { generateAssetKey } from '@/utils/asset-key';

const make = (type: CampaignAsset['type'], names: string[]): CampaignAsset[] =>
  names.map((name) => ({ type, name, key: generateAssetKey(name), imageUrl: `art/${name}.png` }));

const ASSETS = [
  ...make('npc', [
    'Ombu',
    'Ines Calado',
    'Gives-Twice',
    'Little Fig',
    'Breaks-Branches',
    'Abbess Hessarine',
    'The Glass Prophet',
    'Benedito Faro',
    'Factor Ottilie Brandt',
    'Firstleaf',
    "Brandt's Runner",
  ]),
  ...make('character', ['Tavo Brejo', 'Clarice Faro', 'Iolanda of the Coil']),
  ...make('faction', ["Ombu's Children", 'The Coil']),
  ...make('item', ["Ombu's Heart-Knot"]),
];

const named = (text: string) => findNamedNpcs(text, ASSETS).map((asset) => asset.name);

describe('which NPC cards a Gardener’s Heir message gets (#2135)', () => {
  it.each([
    ["Ombu's Children bow. Ombu breathes.", ['Ombu']],
    ['The Prophet smiles.', ['The Glass Prophet']],
    ['Hessarine waits for Brandt.', ['Abbess Hessarine', 'Factor Ottilie Brandt']],
    ['The Abbess flicks her tongue.', ['Abbess Hessarine']],
    ['Ines drops her pole.', ['Ines Calado']],
  ])('%s', (text, expected) => {
    expect(named(text)).toEqual(expected);
  });

  it.each([
    "Ombu's Children kneel at Ombu's Heart-Knot.",
    'Little light is left. Glass shines on the river.',
    'Faro is a common name here.',
    'A prophet of nothing in particular.',
  ])('gives no card for: %s', (text) => {
    expect(named(text)).toEqual([]);
  });

  it.each([
    ['Lady Mira Vance', 'Lady Seraphine greets you at the gate.'],
    ['Lord Varic', 'Lord Blackwood sneers from the balcony.'],
    ['Brother Thorn', 'Brother Aldric blesses the bread.'],
    ['Abbess Hessarine', 'Abbess Mirelle bows.'],
    ['Will Ashdown', 'Will you help us?'],
    ['Ines Calado', 'You meet Ines Brown at the gate.'],
    ['Ines Calado', 'You meet Marta Calado at the gate.'],
  ])('never gives %s’s card for: %s', (name, text) => {
    expect(findNamedNpcs(text, make('npc', [name]))).toEqual([]);
  });

  it('still reads a surname after a word that only opens the sentence', () => {
    expect(named('Then Brandt arrives. "Calado!" she says.')).toEqual([
      'Factor Ottilie Brandt',
      'Ines Calado',
    ]);
  });

  it('does not tag Little Fig for the word "Little"', () => {
    expect(insertAssetTags('Little light is left.', ASSETS)).toBe('Little light is left.');
  });
});

describe('a card with no art (#2135)', () => {
  const noArt: CampaignAsset = { type: 'npc', key: 'ombu', name: 'Ombu', imageUrl: null };

  it('shows the name in an empty frame, with no picture and nothing to open', () => {
    render(
      <MessageAssetDisplay
        assetTags={[{ type: 'npc', key: 'ombu', fullMatch: '' }]}
        getAsset={() => noArt}
      />,
    );

    expect(screen.getByRole('group', { name: 'Ombu, no picture' })).toBeInTheDocument();
    expect(screen.getByTestId('asset-card-empty')).toHaveTextContent('No picture');
    expect(screen.getByText('character')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

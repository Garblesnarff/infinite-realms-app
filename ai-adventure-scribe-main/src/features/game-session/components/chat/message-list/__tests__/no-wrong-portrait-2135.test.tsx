/**
 * #2135: a 30-turn play of The Gardener's Heir showed other people's portraits, gave named
 * NPCs no card and swapped the scene art on a passing mention. Names are the campaign's own.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { MessageAssetDisplay } from '../MessageAssetDisplay';

import type { CampaignAsset } from '@/hooks/use-campaign-assets';

import { parseAssetTags } from '@/features/game-session/utils/parse-asset-tags';
import { insertAssetTags } from '@/services/ai/asset-processor';
import { generateAssetKey } from '@/utils/asset-key';

const asset = (type: CampaignAsset['type'], name: string): CampaignAsset => ({
  type,
  key: generateAssetKey(name),
  name,
  imageUrl: `https://example.test/${generateAssetKey(name)}.png`,
});

const ASSETS = [
  ...[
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
  ].map((name) => asset('npc', name)),
  asset('character', 'Clarice Faro'),
  asset('character', 'Iolanda of the Coil'),
  ...['The Sweet Mud', 'The Sunken Temple', 'The Glass Scar', 'The Coil Door'].map((name) =>
    asset('location', name),
  ),
  asset('item', "Ombu's Heart-Knot"),
  asset('item', "Benedito's Compass"),
  asset('faction', 'The Coil'),
  asset('faction', "Ombu's Children"),
];

const tagged = (text: string, earlier = '', assets: CampaignAsset[] = ASSETS) =>
  parseAssetTags(insertAssetTags(text, assets, earlier)).assets.map(
    (tag) => `${tag.type}:${tag.key}`,
  );

// Real names from other published casts that are also ordinary words.
const OTHER_CASTS = [
  'Constance Rye',
  'Louisa Marsh',
  'Josiah Kettle',
  'Gate Hopefuls',
  'Harbor Row Lamplighters',
].map((name) => asset('npc', name));

describe('#2135: one word of a longer name means someone only after an introduction', () => {
  it.each([
    'Rye is the grain we planted this spring.',
    'Marsh birds call at dusk.',
    'Kettle is still on the stove.',
    'Gate is shut until the bell rings.',
    'Harbor walls are wet with salt.',
    'Little by little the fog lifts.',
    'Fig trees line the bank.',
  ])('tags nothing: %s', (text) => {
    expect(tagged(text, '', [...ASSETS, ...OTHER_CASTS])).toEqual([]);
  });

  it('tags only Constance Rye once her full name has appeared', () => {
    expect(tagged('Constance Rye sets down the sack. Rye is quiet.', '', OTHER_CASTS)).toEqual([
      'npc:constance-rye',
    ]);
    expect(tagged('Rye is quiet.', 'Constance Rye sets down the sack.', OTHER_CASTS)).toEqual([
      'npc:constance-rye',
    ]);
  });

  it('does not count a full name that comes after the single word', () => {
    expect(tagged('Marsh birds call. Later, Louisa Marsh waves.', '', OTHER_CASTS)).toEqual([
      'npc:louisa-marsh',
    ]);
    expect(insertAssetTags('Marsh birds call. Louisa Marsh waves.', OTHER_CASTS)).toBe(
      'Marsh birds call. [ASSET:npc:louisa-marsh] Louisa Marsh waves.',
    );
  });

  it('tags Gives-Twice, a one-word whole name, and Ines only after Ines Calado', () => {
    expect(tagged('Gives-Twice signs to Ines.')).toEqual(['npc:gives-twice']);
    expect(tagged('Ines Calado waits. Gives-Twice signs to Ines.').sort()).toEqual([
      'npc:gives-twice',
      'npc:ines-calado',
    ]);
    expect(tagged('Gives-Twice signs to Ines.', 'Ines Calado poles the barge.').sort()).toEqual([
      'npc:gives-twice',
      'npc:ines-calado',
    ]);
  });

  it('tags The Glass Prophet by a short name after the introduction', () => {
    expect(tagged('The Glass Prophet turns. The Prophet speaks.')).toEqual([
      'npc:the-glass-prophet',
    ]);
    expect(tagged('The Prophet speaks.', 'You find the Glass Prophet.')).toEqual([
      'npc:the-glass-prophet',
    ]);
    expect(tagged('The Prophet speaks.')).toEqual([]);
  });

  it('knows Hessarine and Brandt once they were introduced', () => {
    const earlier = 'Abbess Hessarine meets Factor Ottilie Brandt.';
    expect(tagged('Hessarine nods. Brandt smiles.', earlier).sort()).toEqual([
      'npc:abbess-hessarine',
      'npc:factor-ottilie-brandt',
    ]);
    expect(tagged('Hessarine nods. Brandt smiles.')).toEqual([]);
  });
});

describe('#2135: names inside names, and tags the DM wrote', () => {
  it('does not tag a person or faction inside a longer name', () => {
    expect(tagged("You lift Benedito's Compass.")).toEqual(['item:benedito-compass']);
    expect(tagged("Ombu's Heart-Knot glows.")).toEqual(['item:ombu-heart-knot']);
    expect(tagged('The Coil Door swings open.')).toEqual([]);
  });

  it('does not choose between the two who are called Faro', () => {
    expect(tagged('Someone says the name Faro.')).toEqual([]);
  });

  it('adds no second tag beside the one the DM wrote', () => {
    expect(tagged('[ASSET:npc:prophet] the Prophet waits.')).toEqual(['npc:prophet']);
  });

  it('writes no place tag for a passing mention, so the band keeps the current place', () => {
    expect(tagged('On The Sweet Mud you speak of The Glass Scar and The Sunken Temple.')).toEqual(
      [],
    );
  });
});

describe('#2135: a card never shows another entity', () => {
  const getAsset = (type: string, key: string) =>
    ASSETS.find((entry) => entry.type === type && entry.key === key) ?? null;

  it('shows a designed card with no picture when there is no exact match', () => {
    const { assets } = parseAssetTags('[ASSET:npc:dulce-penedo] Dulce Penedo nods.');
    render(<MessageAssetDisplay assetTags={assets} getAsset={getAsset} />);

    const card = screen.getByRole('button', { name: 'Dulce Penedo, no art' });
    expect(card).toHaveTextContent('No art');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    fireEvent.click(card);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the same card when the picture fails to load', () => {
    const { assets } = parseAssetTags('[ASSET:npc:ines-calado] Ines Calado waits.');
    render(<MessageAssetDisplay assetTags={assets} getAsset={getAsset} />);

    fireEvent.error(screen.getByRole('img', { name: 'Ines Calado' }));
    expect(screen.getByRole('button', { name: 'View Ines Calado' })).toHaveTextContent('No art');
  });
});

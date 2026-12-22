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

const tagged = (text: string) =>
  parseAssetTags(insertAssetTags(text, ASSETS)).assets.map((tag) => `${tag.type}:${tag.key}`);

describe('#2135: every named NPC is tagged, and only them', () => {
  it.each([
    ['Gives-Twice signs to Ines.', ['npc:gives-twice', 'npc:ines-calado']],
    ['The Abbess asks Ines for the pole.', ['npc:abbess-hessarine', 'npc:ines-calado']],
    ['You ask the Glass Prophet why.', ['npc:the-glass-prophet']],
    ['Hessarine nods.', ['npc:abbess-hessarine']],
    [
      'Brandt smiles while Hessarine watches.',
      ['npc:abbess-hessarine', 'npc:factor-ottilie-brandt'],
    ],
  ])('%s', (text, expected) => {
    expect(tagged(text).sort()).toEqual(expected.sort());
  });

  it.each([
    'Fig trees line the bank.',
    'Little by little the fog lifts.',
    'Factor in the current before you pole.',
    'Prophet or madman, the river does not care.',
  ])('takes no name from an ordinary word: %s', (text) => {
    expect(tagged(text)).toEqual([]);
  });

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

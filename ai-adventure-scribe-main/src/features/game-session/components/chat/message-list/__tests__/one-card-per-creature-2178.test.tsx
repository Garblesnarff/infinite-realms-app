import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { parseAssetTags } from '../../../../utils/parse-asset-tags';
import { MessageAssetDisplay } from '../MessageAssetDisplay';

import type { CampaignAsset } from '@/hooks/use-campaign-assets';

/** The Last Bout's manifest lists one person two times: a portrait and a fight token. */
const ASSETS: CampaignAsset[] = [
  { type: 'npc', key: 'ilka-varrick', name: 'Ilka Varrick', imageUrl: '/npc/ilka.png' },
  { type: 'monster', key: 'ilka-varrick', name: 'Ilka Varrick', imageUrl: '/monster/ilka.png' },
  { type: 'monster', key: 'raven', name: 'Raven', imageUrl: '/monster/raven.png' },
  { type: 'faction', key: 'raven', name: 'The Raven', imageUrl: '/faction/raven.png' },
  { type: 'item', key: 'raven', name: 'Raven Brooch', imageUrl: '/item/raven.png' },
];
const getAsset = (type: string, key: string): CampaignAsset | null =>
  ASSETS.find((asset) => asset.type === type && asset.key === key) ?? null;

const pictures = (text: string): Array<string | null> => {
  render(<MessageAssetDisplay assetTags={parseAssetTags(text).assets} getAsset={getAsset} />);
  return screen.queryAllByRole('img').map((image) => image.getAttribute('src'));
};

describe('one creature is one card (#2178)', () => {
  it('Ilka tagged as an NPC and as a monster is one card, the first tag’s', () => {
    expect(pictures('Ilka bows. [ASSET:NPC:ilka-varrick] [ASSET:MONSTER:ilka-varrick]')).toEqual([
      '/npc/ilka.png',
    ]);
  });

  it('the fight tag first keeps the fight card', () => {
    expect(pictures('[ASSET:MONSTER:ilka-varrick] Ilka lunges. [ASSET:NPC:ilka-varrick]')).toEqual([
      '/monster/ilka.png',
    ]);
  });

  it('a card with art wins over an earlier tag with none', () => {
    expect(pictures('[ASSET:NPC:raven] [ASSET:MONSTER:raven]')).toEqual(['/monster/raven.png']);
  });

  it('an item or a faction with a creature’s name keeps its own card', () => {
    expect(pictures('[ASSET:MONSTER:raven] [ASSET:FACTION:raven] [ASSET:ITEM:raven]')).toHaveLength(
      3,
    );
  });

  it('two different creatures stay two cards, and no tag is no card', () => {
    expect(
      pictures('[ASSET:NPC:ilka-varrick] [ASSET:MONSTER:raven] [ASSET:MONSTER:ilka-varrick]'),
    ).toEqual(['/npc/ilka.png', '/monster/raven.png']);
  });

  it('a message with no tag shows nothing', () => {
    expect(pictures('')).toEqual([]);
  });
});

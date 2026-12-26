/**
 * #2357: a small place asks the store for a small copy of a picture. When the copy cannot be had,
 * the original comes once, and then the look without a picture. In the browser a 404, a 400 and a
 * connection that times out all end in the same `error` event, which is what fireEvent sends here.
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SmallPicture, useSmallBackground } from '../SmallPicture';

import { LandingCampaigns } from '@/components/launch/LandingCampaigns';
import { IRThumb } from '@/components/ui/ir-primitives';
import { AssetCard } from '@/features/game-session/components/chat/message-list/MessageAssetCards';
import { SceneImageBand } from '@/features/game-session/components/chat/message-list/SceneImageBand';

const ORIGINAL =
  'https://store.example.test/storage/v1/object/public/campaign-images/twelve-bells/scene.png';
const SMALL = '/storage/v1/render/image/public/campaign-images/twelve-bells/scene.png';

vi.mock('@/hooks/use-starter-campaigns', () => ({
  useStarterCampaigns: () => {
    const card = {
      id: 'c1',
      slug: 'twelve-bells',
      title: 'Twelve Bells',
      genre: ['Horror'],
      difficulty: 'medium',
      coverImageUrl: ORIGINAL,
    };
    return { featuredCampaigns: [card], campaigns: [card], isLoading: false };
  },
}));

afterEach(() => vi.unstubAllGlobals());

const picture = (box: HTMLElement): HTMLImageElement | null => box.querySelector('img');

const PLACES: Array<[string, React.ReactElement, (box: HTMLElement) => void]> = [
  [
    'a landing card',
    <MemoryRouter key="l">
      <LandingCampaigns />
    </MemoryRouter>,
    (box) => {
      expect(picture(box)).toBeNull();
      expect(screen.getByText('T')).toBeInTheDocument();
    },
  ],
  [
    'an asset card',
    <AssetCard
      key="a"
      asset={{ id: 'a1', name: 'Bell', type: 'item', imageUrl: ORIGINAL } as never}
    />,
    (box) => {
      expect(picture(box)).toBeNull();
      expect(screen.getByText('No art')).toBeInTheDocument();
    },
  ],
  [
    'the scene band',
    <SceneImageBand key="s" url={ORIGINAL} caption="The Square" />,
    (box) => expect(box).toBeEmptyDOMElement(),
  ],
];

describe('small places load small pictures (#2357)', () => {
  it.each(PLACES)(
    '%s: the small copy, then the original once, then no picture',
    (_n, place, none) => {
      const { container } = render(place);
      expect(picture(container)?.src).toContain(SMALL);

      fireEvent.error(picture(container)!);
      expect(picture(container)?.src).toBe(ORIGINAL);

      fireEvent.error(picture(container)!);
      none(container);
    },
  );

  it('asks for three pixels for each CSS pixel of a thumbnail', () => {
    const { container } = render(<IRThumb src={ORIGINAL} size={40} />);
    const url = new URL(picture(container)!.src);
    expect(url.pathname).toBe(SMALL);
    expect(url.searchParams.get('width')).toBe('120');
    expect(url.searchParams.get('height')).toBe('120');
  });

  it('keeps the shape of the scene picture, and opens the original at full size', () => {
    render(<SceneImageBand url={ORIGINAL} caption="The Square" />);
    const small = new URL(screen.getByRole<HTMLImageElement>('img').src);
    expect(small.searchParams.get('resize')).toBe('contain');
    expect(screen.getByRole('link', { name: 'Open The Square full size' })).toHaveAttribute(
      'href',
      ORIGINAL,
    );
  });

  it.each([
    'data:image/png;base64,AAAA',
    '/images/classes/bard-class-card-background.webp',
    'https://pictures.example.test/hero.png',
    'https://store.example.test/storage/v1/object/sign/private/hero.png?token=t',
  ])('leaves %s as it is, and one error is enough', (source) => {
    const failed = vi.fn();
    const { container } = render(
      <SmallPicture source={source} alt="" pixels={[120, 120]} onError={failed} />,
    );
    expect(picture(container)).toHaveAttribute('src', source);
    fireEvent.error(picture(container)!);
    expect(picture(container)).toHaveAttribute('src', source);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it('asks for the small copy again when the place shows another picture', () => {
    const { container, rerender } = render(
      <SmallPicture source={ORIGINAL} alt="" pixels={[120, 120]} />,
    );
    fireEvent.error(picture(container)!);
    rerender(
      <SmallPicture source={ORIGINAL.replace('scene', 'tower')} alt="" pixels={[120, 120]} />,
    );
    expect(picture(container)?.src).toContain(SMALL.replace('scene', 'tower'));
  });

  it('a background goes to the original once and does not ask again', () => {
    const asked: Array<{ src: string; onerror: (() => void) | null }> = [];
    vi.stubGlobal(
      'Image',
      class {
        src = '';
        onerror: (() => void) | null = null;
        constructor() {
          asked.push(this);
        }
      },
    );
    const { result } = renderHook(() => useSmallBackground(ORIGINAL, [1280, 1280], 'contain'));
    expect(result.current).toContain(SMALL);
    expect(asked[0].src).toBe(result.current);

    act(() => asked[0].onerror?.());
    expect(result.current).toBe(ORIGINAL);
    expect(asked).toHaveLength(1);
  });
});

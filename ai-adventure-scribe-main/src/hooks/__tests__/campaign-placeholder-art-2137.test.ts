/** #2137: a campaign with no art shows the neutral picture, and no picture says it is loading. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useCampaignImageHotLoading } from '../use-image-hot-loading';

vi.mock('@/services/user-data-api', () => ({
  userDataApi: { getCampaign: vi.fn().mockResolvedValue({ background_image: null }) },
}));

describe('campaign placeholder art (#2137)', () => {
  it('is the neutral picture, with no words in it', () => {
    const { result, unmount } = renderHook(() => useCampaignImageHotLoading('camp-1'));
    expect(result.current.imageUrl).toBe('/card-placeholder.svg');
    unmount();

    const art = readFileSync(resolve(process.cwd(), 'public/card-placeholder.svg'), 'utf8');
    expect(art).not.toMatch(/<text/);
  });
});

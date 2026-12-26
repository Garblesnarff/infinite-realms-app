/** #2373: at the daily limit the story offers no Retry, because it cannot work. */
import { render, screen } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { DMMessage } from '../DMMessage';

import type { PictureTrouble } from '@/services/picture-request';

vi.mock('@/contexts/CampaignAssetsContext', () => ({
  useCampaignAssetsContext: () => ({ getAsset: () => null, assets: [] }),
}));
vi.mock('@/contexts/SceneBackgroundContext', () => ({
  useSceneBackground: () => ({ setSceneBackground: vi.fn() }),
}));
vi.mock('../MessageVoicePlayer', () => ({ MessageVoicePlayer: () => null }));
vi.mock('../NarrationSpeedControl', () => ({ NarrationSpeedControl: () => null }));
vi.mock('../../../story-map/useStoryMap', () => ({ useStoryMap: () => ({ data: null }) }));

const show = (imageError?: PictureTrouble) =>
  render(
    <MemoryRouter>
      <DMMessage
        message={{ id: 'dm-1', sender: 'dm', text: 'A clock stops.' } as never}
        messageId="dm-1"
        isFirstInGroup
        isLastInGroup
        displayContent="A clock stops."
        isExpanded
        onToggleExpanded={() => {}}
        isGeneratingImage={false}
        imageError={imageError}
        onGenerateImage={() => {}}
      />
    </MemoryRouter>,
  );

it.each([
  [undefined, 'Illustrate this scene'],
  [
    { text: 'No picture this time. Nothing was counted.', canRetry: true },
    'Couldn’t illustrate · Retry',
  ],
])('%o offers "%s"', (trouble, label) => {
  show(trouble);
  expect(screen.getByRole('button', { name: label })).toBeEnabled();
  if (trouble) expect(screen.getByText(trouble.text)).toBeVisible();
});

it('says why and offers nothing when another press cannot work today', () => {
  show({ text: 'You have used all your pictures for today.', canRetry: false });
  expect(screen.getByText('You have used all your pictures for today.')).toBeVisible();
  expect(screen.queryByRole('button', { name: /illustrate/i })).toBeNull();
});

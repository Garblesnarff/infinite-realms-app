/** #2373: at the daily limit the story offers no Retry, because it cannot work. */
import { render, screen } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { DMMessage } from '../DMMessage';

vi.mock('@/contexts/CampaignAssetsContext', () => ({
  useCampaignAssetsContext: () => ({ getAsset: () => null, assets: [] }),
}));
vi.mock('@/contexts/SceneBackgroundContext', () => ({
  useSceneBackground: () => ({ setSceneBackground: vi.fn() }),
}));
vi.mock('../MessageVoicePlayer', () => ({ MessageVoicePlayer: () => null }));
vi.mock('../NarrationSpeedControl', () => ({ NarrationSpeedControl: () => null }));
vi.mock('../../../story-map/useStoryMap', () => ({ useStoryMap: () => ({ data: null }) }));

const show = (imageError?: string) =>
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
  ['No picture this time. Nothing was counted.', 'Couldn’t illustrate · Retry'],
])('%o offers "%s"', (trouble, label) => {
  show(trouble);
  expect(screen.getByRole('button', { name: label })).toBeEnabled();
  if (trouble) expect(screen.getByText(trouble)).toBeVisible();
});

it.each([
  'You have used all your pictures for today. You get new ones at 6:00 PM.',
  'The picture service did not work too many times today. Nothing was counted.',
  'This session has used all of its scene images.',
])('says "%s" and offers nothing', (words) => {
  show(words);
  expect(screen.getByText(words)).toBeVisible();
  expect(screen.queryByRole('button', { name: /illustrate/i })).toBeNull();
});

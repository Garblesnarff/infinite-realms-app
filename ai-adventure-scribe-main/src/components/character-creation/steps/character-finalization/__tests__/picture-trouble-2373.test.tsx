/* eslint-disable @typescript-eslint/no-explicit-any */
/** #2373: a press that brings no picture says so beside its button, and the message stays. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import CharacterFinalization from '../../CharacterFinalization';

import { characterReducer, initialState } from '@/contexts/character/character-reducer';
import { ApiClientError } from '@/infrastructure/api/rest-client';

const harness = vi.hoisted(() => ({
  current: null as { state: any; dispatch: React.Dispatch<any> } | null,
  toast: vi.fn(),
  quota: vi.fn(),
  avatar: vi.fn(),
  sheet: vi.fn(),
}));

vi.mock('@/contexts/CharacterContext', () => ({ useCharacter: () => harness.current }));
vi.mock('@/contexts/CampaignContext', () => ({
  useCampaign: () => ({ state: { campaign: null } }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: harness.toast }) }));
vi.mock('@/services/character-image-generator', () => ({
  characterImageGenerator: {
    generateAvatarImage: harness.avatar,
    generateCharacterImage: harness.sheet,
  },
}));
vi.mock('@/infrastructure/api', async (importOriginal) => {
  const original = (await importOriginal()) as Record<string, any>;
  return {
    ...original,
    llmApiClient: { ...original.llmApiClient, getImageQuotaStatus: harness.quota },
  };
});

function StateHarness(): React.JSX.Element {
  const [state, dispatch] = React.useReducer(characterReducer, {
    ...initialState,
    character: { ...initialState.character, name: 'Ilse Vorn' } as any,
  });
  harness.current = { state, dispatch: dispatch as React.Dispatch<any> };
  return <CharacterFinalization />;
}

const quota = (remaining: number) => ({
  plan: 'pro',
  limits: { daily: { image: 2 } },
  usage: 2 - remaining,
  remaining,
});
const refused = (status: number) =>
  Object.assign(new ApiClientError(`API ${status}: x`, status, true), { counted: false });

beforeEach(() => {
  vi.clearAllMocks();
  harness.quota.mockResolvedValue(quota(2));
  render(
    <MemoryRouter>
      <StateHarness />
    </MemoryRouter>,
  );
});

it.each([
  ['Generate Avatar', harness.avatar],
  ['Generate Design Sheet', harness.sheet],
])('%s: no picture came', async (name, generator) => {
  await screen.findByText('2 image generations remaining today');
  generator.mockRejectedValueOnce(refused(502));
  fireEvent.click(screen.getByRole('button', { name }));
  expect(await screen.findByText('No picture this time. Nothing was counted.')).toBeVisible();
  // The number above the button is read again, and nothing says that a picture was made.
  await waitFor(() => expect(harness.quota).toHaveBeenCalledTimes(2));
  expect(harness.toast).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name })).toBeEnabled();

  // The next press takes the old message away.
  generator.mockReturnValueOnce(new Promise(() => {}));
  fireEvent.click(screen.getByRole('button', { name }));
  await waitFor(() =>
    expect(screen.queryByText('No picture this time. Nothing was counted.')).toBeNull(),
  );
});

it('at the daily limit the button is off, and the card says what it will show', async () => {
  await screen.findByText('2 image generations remaining today');
  harness.quota.mockResolvedValue(quota(0));
  harness.avatar.mockRejectedValueOnce(refused(402));
  fireEvent.click(screen.getByRole('button', { name: 'Generate Avatar' }));
  expect(await screen.findByText(/^You have used all your pictures for today/)).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Generate Avatar' })).toBeDisabled(),
  );
  expect(screen.getByText(/the hero card will show the avatar/)).toBeVisible();
});

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { LeftRailLive } from '../LeftRailLive';

const table = vi.hoisted(() => ({ fight: false, rules: {} as unknown }));
vi.mock('@/contexts/CampaignContext', () => ({
  useOptionalCampaign: () => ({ state: { campaign: { rules_config: table.rules } } }),
}));
const characterState = vi.hoisted(() => ({
  id: 'char-99' as string | undefined,
  url: 'primary-image' as string | undefined,
}));
vi.mock('@/contexts/CharacterContext', () => ({
  useOptionalCharacter: () => ({
    state: { character: { id: characterState.id, image_url: characterState.url } },
  }),
}));
vi.mock('@/contexts/MessageContext', () => ({ useMessageContext: () => ({ messages: [] }) }));
vi.mock('../useOverhaulViewModel', () => ({
  useOverhaulViewModel: () => ({
    character: { avatarUrl: 'fallback-avatar' },
    campaign: {},
    party: [],
    partyMax: 1,
    combat: { active: table.fight },
  }),
}));
vi.mock('../LeftRail', () => ({
  LeftRail: () => null,
  TableCharacterCard: ({
    characterId,
    preferredPortrait,
    character,
    canLevelUp,
  }: {
    canLevelUp?: boolean;
    characterId?: string;
    preferredPortrait?: string;
    character: { avatarUrl?: string };
  }) => (
    <span data-testid="character-portrait-source" data-can-level-up={String(canLevelUp)}>
      {characterId ?? 'none'} | {preferredPortrait ?? 'none'} | {character.avatarUrl}
    </span>
  ),
}));

describe('Table character portrait source', () => {
  it('prefers the character image, falling back to the sheet avatar, and forwards characterId', () => {
    const view = render(<LeftRailLive sessionId="session" onOpenSheet={() => {}} />);
    expect(screen.getByTestId('character-portrait-source')).toHaveTextContent(
      'char-99 | primary-image | fallback-avatar',
    );
    characterState.url = undefined;
    view.rerender(<LeftRailLive sessionId="session" onOpenSheet={() => {}} />);
    expect(screen.getByTestId('character-portrait-source')).toHaveTextContent(
      'char-99 | none | fallback-avatar',
    );
  });
});

describe('Level Up on the card (#2373)', () => {
  it.each([
    ['true', 'the table is at rest', false, {}],
    ['false', 'a fight is on', true, {}],
    ['false', 'the campaign gives levels at milestones', false, { levelingMode: 'milestone' }],
  ])('is %s when %s', (allowed, _why, fight, rules) => {
    Object.assign(table, { fight, rules });
    render(<LeftRailLive sessionId="session" onOpenSheet={() => {}} />);
    expect(screen.getByTestId('character-portrait-source')).toHaveAttribute(
      'data-can-level-up',
      allowed,
    );
  });
});

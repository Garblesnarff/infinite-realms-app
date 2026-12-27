import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { buildNpcEngineMessage } from '../../../../../../../shared/npc-engine-message';
import {
  ENEMY_STRIKES_DOWNED_PLAYER,
  REEVES,
  SCHOLAR,
} from '../../../../../../../shared/test-fixtures/engine-results';
import { FallenStoryLog } from '../DeathScreen';

import type { ChatMessage } from '@/types/game';

const { DM_TEXT, state } = vi.hoisted(() => {
  const DM_TEXT = [
    'The torchlight catches on [ASSET:npc:professor-vale] Professor Vale\'s spectacles. She says, "**Mind the gap** on the eastern stair." The cold air smells faintly of *ozone.',
    '',
    'A low rumble answers from somewhere below.',
    '',
    '```ROLL_REQUESTS_V1',
    '{"rolls":[{"type":"check","formula":"1d20+2","purpose":"Perception","dc":14}]}',
    '```',
    '',
    "VISUAL PROMPT: A dim stone stairwell lit by a single torch, Professor Vale's silhouette above.",
    '',
    '⚙️ Engine: The Storyteller rolled 15 + 2 = 17 vs DC 14 — SUCCESS.',
  ].join('\n');
  const state: {
    messages: ChatMessage[];
    historyReady: boolean;
    hasMore: boolean;
    isLoading: boolean;
    isFetchingMore: boolean;
    loadMore: ReturnType<typeof vi.fn>;
  } = {
    messages: [{ id: 'm1', sender: 'dm', text: DM_TEXT }],
    historyReady: true,
    hasMore: false,
    isLoading: false,
    isFetchingMore: false,
    loadMore: vi.fn(),
  };
  return { DM_TEXT, state };
});

vi.mock('@/contexts/MessageContext', () => ({
  useMessageContext: () => state,
}));
vi.mock('@/contexts/CampaignAssetsContext', () => ({
  useCampaignAssetsContext: () => ({ getAsset: vi.fn(), assets: [] }),
}));
vi.mock('@/contexts/SceneBackgroundContext', () => ({
  useSceneBackground: () => ({ setSceneBackground: vi.fn() }),
}));
vi.mock('@/features/game-session/components/chat/message-list/MessageAssetDisplay', () => ({
  MessageAssetDisplay: () => null,
}));
vi.mock('@/features/game-session/components/chat/message-list/MessageVoicePlayer', () => ({
  MessageVoicePlayer: () => null,
}));

import { DMMessage } from '@/features/game-session/components/chat/message-list/DMMessage';
import { formatDiceRoll } from '@/features/game-session/components/chat/message-list/utils/dice-roll-formatter';

const renderChatNarrative = (): string => {
  const { container } = render(
    <DMMessage
      message={{ sender: 'dm', text: DM_TEXT }}
      messageId="dm-1"
      isFirstInGroup
      isLastInGroup
      displayContent={DM_TEXT}
      isExpanded={false}
      onToggleExpanded={vi.fn()}
      isGeneratingImage={false}
      onGenerateImage={vi.fn()}
    />,
  );
  const narrative = container.querySelector('.dm-narrative');
  expect(narrative).not.toBeNull();
  return narrative?.textContent ?? '';
};

const ENGINE_CARDS = buildNpcEngineMessage(
  [
    { id: REEVES.id, name: REEVES.name, participantType: 'monster', maxHp: 12 },
    { id: SCHOLAR.id, name: SCHOLAR.name, participantType: 'player', maxHp: 7 },
  ],
  4,
  { type: 'attack', actorId: REEVES.id, targetId: SCHOLAR.id },
  ENEMY_STRIKES_DOWNED_PLAYER,
).context.engineCards;

describe('FallenStoryLog (#464)', () => {
  it('renders the exact chat display path for a DM message', () => {
    const chatText = renderChatNarrative();

    const { container } = render(<FallenStoryLog />);
    const storyText = container.querySelector('.whitespace-pre-wrap')?.textContent ?? '';

    expect(storyText).toBe(chatText);
  });

  it('drops asset tags, bold markers, visual prompts, roll requests and orphan asterisks', () => {
    render(<FallenStoryLog />);
    const log = screen.getByTestId('death-screen-story-log');
    const text = log.textContent ?? '';

    expect(text).not.toContain('[ASSET');
    expect(text).not.toContain('**');
    expect(text).not.toContain('*');
    expect(text).not.toContain('VISUAL PROMPT');
    expect(text).not.toContain('ROLL_REQUESTS_V1');
    expect(text).toContain('Professor Vale');
    expect(text).toContain('Mind the gap');
  });

  it('renders the location and bold choice as clean prose', () => {
    state.messages = [
      {
        id: 'd1',
        sender: 'dm',
        text: '[ASSET:location:base-camp-alpha] Base Camp Alpha\n\n**Question the Professor**',
      },
    ];
    render(<FallenStoryLog />);
    const log = screen.getByTestId('death-screen-story-log');
    expect(log).toHaveTextContent('Base Camp Alpha');
    expect(log).toHaveTextContent('Question the Professor');
    expect(log).not.toHaveTextContent('[ASSET:');
    expect(log).not.toHaveTextContent('**');
    state.messages = [{ id: 'm1', sender: 'dm', text: DM_TEXT }];
  });

  it('keeps player text including A./--- lines and omits system messages', () => {
    const playerText = 'I pick one:\nA. Climb the stair\n---\nB. Wait here';
    const systemText = 'Session saved.\n---\nC. Checkpoint 3';
    state.messages = [
      { id: 'p1', sender: 'player', text: playerText },
      { id: 's1', sender: 'system', text: systemText },
    ];
    render(<FallenStoryLog />);
    const log = screen.getByTestId('death-screen-story-log');
    expect(log.textContent).toContain('A. Climb the stair');
    expect(log.textContent).toContain('B. Wait here');
    expect(log.textContent).not.toContain('C. Checkpoint 3');
    state.messages = [{ id: 'm1', sender: 'dm', text: DM_TEXT }];
  });

  it('filters after preparing: roll-only and engine-only DM rows render no header', () => {
    state.messages = [
      { id: 'm1', sender: 'dm', text: DM_TEXT },
      {
        id: 'm2',
        sender: 'dm',
        text: '```ROLL_REQUESTS_V1\n{"rolls":[{"type":"check","formula":"1d20","purpose":"Stealth","dc":12}]}\n```',
      },
      { id: 'm3', sender: 'dm', text: '⚙️ Engine: The Storyteller rolled 9 vs DC 12 — FAIL.' },
    ];
    render(<FallenStoryLog />);
    expect(screen.getByTestId('death-screen-story-log').children).toHaveLength(1);
    state.messages = [{ id: 'm1', sender: 'dm', text: DM_TEXT }];
  });

  it('shows story and actions without internal messages or role labels', () => {
    state.messages = [
      {
        id: 'd1',
        sender: 'dm',
        text: 'The door opens.\n⚙️ Engine: A roll was made.\nThe chamber is dark.',
      },
      { id: 'p1', sender: 'player', text: 'I raise my lantern.' },
      {
        id: 's1',
        sender: 'system',
        text: 'Combat ended - the party was defeated (reason: party_defeated)',
      },
      {
        id: 's2',
        sender: 'system',
        text: 'Something went wrong while processing your turn. Try sending your message again or rephrasing your action.',
      },
    ];
    render(<FallenStoryLog />);
    const log = screen.getByTestId('death-screen-story-log');
    expect(log).toHaveTextContent('The door opens.');
    expect(log).toHaveTextContent('The chamber is dark.');
    expect(log).toHaveTextContent('I raise my lantern.');
    expect(log).not.toHaveTextContent('Engine:');
    expect(log).not.toHaveTextContent('party_defeated');
    expect(log).not.toHaveTextContent('I encountered an issue');
    expect(log).not.toHaveTextContent(/System|Dungeon Master|You/);
    state.messages = [{ id: 'm1', sender: 'dm', text: DM_TEXT }];
  });

  it('sets the words of the hero apart from the words of the DM (#2402)', () => {
    state.messages = [
      { id: 'd1', sender: 'dm', text: 'The door opens.' },
      { id: 'p1', sender: 'player', text: 'I raise my lantern.', characterName: 'Tavo' },
    ];
    render(<FallenStoryLog />);
    const heroWords = screen.getAllByRole('group', { name: 'Your words' });
    expect(heroWords).toHaveLength(1);
    expect(heroWords[0]).toHaveTextContent('Tavo');
    expect(heroWords[0]).toHaveTextContent('I raise my lantern.');
    expect(heroWords[0]).not.toHaveTextContent('The door opens.');
    state.messages = [{ id: 'm1', sender: 'dm', text: DM_TEXT }];
  });

  it('omits dice results and includes combat rounds through the fatal result', () => {
    const participants = [
      { id: 'hero', name: 'The Apprentice', participantType: 'player', maxHp: 7 },
      { id: 'spider', name: 'Spider', participantType: 'monster', maxHp: 10 },
    ];
    const attack = (round: number, hp: number, dead: boolean) =>
      buildNpcEngineMessage(
        participants,
        round,
        { type: 'attack', actorId: 'spider', targetId: 'hero' },
        {
          d20: 12,
          attackBonus: 5,
          totalAttackRoll: 17,
          targetAC: 11,
          hit: true,
          finalDamage: 3,
          damageType: 'piercing',
          targetNewHp: hp,
          targetIsConscious: false,
          targetIsDead: dead,
        },
      );
    const first = attack(1, 0, false);
    const fatal = attack(3, 0, true);
    state.messages = [
      { id: 'd1', sender: 'dm', text: 'The spider emerges.' },
      { id: 'p1', sender: 'player', text: 'I study the bisque.' },
      {
        id: 'r1',
        sender: 'player',
        text: formatDiceRoll({
          id: 'r1',
          requestType: 'skill_check',
          description: 'Investigation check to study the bisque',
          rollConfig: { dieType: 20, count: 1, modifier: 5 },
          timestamp: new Date(0),
          status: 'completed',
          result: {
            dieType: 20,
            count: 1,
            modifier: 5,
            total: 17,
            naturalRoll: 12,
            results: [12],
            keptResults: [12],
          },
          dc: 15,
        }),
        context: { intent: 'dice_roll' },
      },
      {
        id: 'e1',
        sender: 'system',
        text: first.text,
        context: { intent: 'combat_pending_intent', engineCards: first.context.engineCards },
      },
      { id: 'd2', sender: 'dm', text: 'Death saving throw.' },
      { id: 'e2', sender: 'system', ...fatal },
    ];
    render(<FallenStoryLog />);
    const log = screen.getByTestId('death-screen-story-log');
    expect(log).toHaveTextContent('I study the bisque.');
    expect(log).not.toHaveTextContent('nat 12+5');
    expect(log).toHaveTextContent('Spider attacks The Apprentice');
    expect(log).toHaveTextContent('The Apprentice is dead.');
    expect(log).not.toHaveTextContent('Engine:');
    state.messages = [{ id: 'm1', sender: 'dm', text: DM_TEXT }];
  });

  it('#1431: a combined downed strike keeps its damage and failure facts in one card', () => {
    const combined = buildNpcEngineMessage(
      [
        { id: REEVES.id, name: REEVES.name, participantType: 'monster', maxHp: 12 },
        { id: SCHOLAR.id, name: SCHOLAR.name, participantType: 'player', maxHp: 7 },
      ],
      4,
      { type: 'attack', actorId: REEVES.id, targetId: SCHOLAR.id },
      ENEMY_STRIKES_DOWNED_PLAYER,
    );
    state.messages = [{ id: 'combined-downed-strike', sender: 'system', ...combined }];
    render(<FallenStoryLog />);
    const log = screen.getByTestId('death-screen-story-log');
    expect(log).toHaveTextContent('automatic critical hit');
    expect(log).toHaveTextContent('Two death-save failures');
    expect(log).toHaveTextContent('6 slashing damage');
    expect(log).not.toHaveTextContent('The Scholar is unconscious.');
    expect(log.children).toHaveLength(1);
    state.messages = [{ id: 'm1', sender: 'dm', text: DM_TEXT }];
  });

  it('a line that is saved without its round does not start "Round 1" again (#2373)', () => {
    const line = (id: string, context: Record<string, unknown>): ChatMessage => ({
      id,
      sender: 'system',
      text: '',
      context: { engineCards: ENGINE_CARDS, ...context },
    });
    const rounds = (): Array<string | null> =>
      screen.queryAllByTestId('death-story-round-divider').map((divider) => divider.textContent);

    state.messages = [
      line('a', { round: 3 }),
      line('b', { round: 4 }),
      line('c', {}),
      line('d', { round: 4 }),
      line('next fight', { round: 1 }),
    ];
    const { unmount } = render(<FallenStoryLog />);
    expect(rounds()).toEqual(['Round 3', 'Round 4', 'Round 1']);
    unmount();

    state.messages = [line('only', {})];
    render(<FallenStoryLog />);
    expect(rounds()).toEqual([]);
    expect(screen.getByTestId('death-screen-story-log').children).toHaveLength(1);
    state.messages = [{ id: 'm1', sender: 'dm', text: DM_TEXT }];
  });

  it('loads the remaining history pages while the story is open', () => {
    state.loadMore.mockClear();
    state.hasMore = true;
    state.messages = [{ id: 'new', sender: 'dm', text: 'The final round.' }];
    const { rerender } = render(<FallenStoryLog />);
    expect(state.loadMore).toHaveBeenCalledTimes(1);
    state.messages = [{ id: 'old', sender: 'dm', text: 'The beginning.' }, ...state.messages];
    rerender(<FallenStoryLog />);
    expect(state.loadMore).toHaveBeenCalledTimes(2);
    state.hasMore = false;
    rerender(<FallenStoryLog />);
    expect(screen.getByTestId('death-screen-story-log')).toHaveTextContent('The beginning.');
    expect(screen.getByTestId('death-screen-story-log')).toHaveTextContent('The final round.');
    state.messages = [{ id: 'm1', sender: 'dm', text: DM_TEXT }];
  });
});

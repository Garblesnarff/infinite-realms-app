import { useQueryClient } from '@tanstack/react-query';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';

import {
  DYING_SCHOLAR_ENCOUNTER,
  DYING_SCHOLAR_PARTICIPANT,
} from '../shared/test-fixtures/dying-participant-wire';
import { TooltipProvider } from '../src/components/ui/tooltip';
import { AuthProvider } from '../src/contexts/AuthContext';
import { CampaignProvider, useCampaign } from '../src/contexts/CampaignContext';
import { CharacterProvider } from '../src/contexts/CharacterContext';
import { useGame } from '../src/contexts/GameContext';
import { GameLayout } from '../src/features/game-session/components/game/game-content/GameLayout';
import GameProviders from '../src/features/game-session/components/game/GameProviders';
import { TRPCProvider } from '../src/infrastructure/api';
import { userDataApi } from '../src/services/user-data-api';
import '../src/index.css';

const params = new URLSearchParams(window.location.search);
const place = params.get('place');

const story = [
  ['dm', 'The rope hangs over a dark chasm.'],
  ['player', 'I test the rope.'],
  ['dm', 'The rope is wet but firm.'],
  ['dm', '⚙️ Engine: You rolled 14 + 2 = 16 vs DC 12 — SUCCESS.'],
  ['dm', 'You lower yourself toward the ledge.'],
  ['dm', '⚙️ Engine: You rolled 4 + 2 = 6 vs DC 12 — FAILED.'],
  ['dm', 'The ledge comes into view.'],
].map(([speaker_type, message], index) => ({
  id: `message-${index}`,
  speaker_type,
  message,
  timestamp: `2026-11-05T00:00:0${index}.000Z`,
  sequence_number: index + 1,
  context: index === 0 && place ? { location: place } : {},
}));
story.push(
  {
    id: 'message-system',
    speaker_type: 'system',
    message: 'Athletics 17 SUCCESS',
    timestamp: '2026-11-05T00:00:07.000Z',
    sequence_number: 8,
    context: {},
  },
  {
    id: 'message-summary',
    speaker_type: 'system',
    message: '',
    timestamp: '2026-11-05T00:00:08.000Z',
    sequence_number: 9,
    context: {
      combatData: {
        type: 'summary',
        summary: {
          rounds: 2,
          totalDamage: 9,
          outcome: 'The foe falls.',
          participants: [
            { name: 'Captain Reeves', damageDealt: 0, damageTaken: 9, status: 'dead' },
          ],
        },
      },
    },
  },
);
// ?long=true (#2132): a DM reply of about 1,400 characters with four options is the newest row, and
// `window.arriveDmReply()` makes a second one arrive, as a finished turn does.
const PARAGRAPH =
  'The lantern throws a long yellow light across the flooded hall, and every step sends slow rings over the black water. Ines wades beside you with her blade low, counting the doors under her breath. ';
const longReply = (opening: string): string =>
  [
    opening,
    PARAGRAPH + PARAGRAPH,
    PARAGRAPH + PARAGRAPH,
    PARAGRAPH + PARAGRAPH,
    'The last door waits.',
  ]
    .join('\n\n')
    .concat(
      '\n\nA. **Open the door**, and keep the lantern high.\nB. **Listen first**, with an ear to the wood.\nC. **Search the water**, for whatever sank here.\nD. **Turn back**, and try the stair.',
    );
const dmRow = (id: number, message: string): (typeof story)[number] => ({
  id: `message-long-${id}`,
  speaker_type: 'dm',
  message,
  timestamp: `2026-11-05T00:01:0${id}.000Z`,
  sequence_number: 20 + id,
  context: {},
});
// ?opening=true (#2132): the story is empty until `window.arriveRows()` brings rows, as a new
// game's opening scene comes.
if (params.get('opening') === 'true') story.length = 0;
if (params.get('long') === 'true')
  story.push(dmRow(1, longReply('FIRSTLINE-ONE the water is cold.')));
userDataApi.listSessionMessages = async () => ({
  messages: story.map((row) => ({ ...row })),
  total: story.length,
  hasMore: false,
});

// ?combat=true: the fight comes from the active-combat read, as in the game. The client-side
// `startCombat` this fixture used to call was removed in #1663. Each participant is built from
// the real producer's wire shape (`dying-participant-wire.ts`, held to `getCombatState` by the
// real-database suite): the hero at 7/7 with the turn, Captain Reeves wounded at 9/12, and with
// ?many=true twelve more wounded opponents.
if (params.get('combat') === 'true') {
  const participant = (
    id: string,
    name: string,
    participantType: 'player' | 'monster',
    turnOrder: number,
    hp: { current: number; max: number },
    armorClass: number,
  ) => ({
    ...DYING_SCHOLAR_PARTICIPANT,
    id,
    name,
    participantType,
    characterId: participantType === 'player' ? 'fixture-hero' : null,
    initiative: participantType === 'player' ? 15 : 0,
    turnOrder,
    isActive: true,
    armorClass,
    maxHp: hp.max,
    position: { ...DYING_SCHOLAR_PARTICIPANT.position, x: 1 + turnOrder, y: 1 },
    status: {
      ...DYING_SCHOLAR_PARTICIPANT.status,
      participantId: id,
      currentHp: hp.current,
      maxHp: hp.max,
      isConscious: true,
      deathSavesFailures: 0,
    },
    vitalState: 'standing',
  });
  const combat = {
    encounter: { ...DYING_SCHOLAR_ENCOUNTER, sessionId: 'layout-session', currentRound: 1 },
    participants: [
      participant('hero', 'The Scholar', 'player', 0, { current: 7, max: 7 }, 11),
      participant('foe', 'Captain Reeves', 'monster', 1, { current: 9, max: 12 }, 12),
      ...(params.get('many') === 'true'
        ? Array.from({ length: 12 }, (_, index) =>
            participant(
              `foe-${index}`,
              `Long-named opponent ${index + 1}`,
              'monster',
              index + 2,
              { current: 9, max: 12 },
              12,
            ),
          )
        : []),
    ],
  };
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (
      new URL(url, window.location.href).pathname.endsWith('/combat/sessions/layout-session/active')
    )
      return Promise.resolve(
        new Response(JSON.stringify({ combat }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    return realFetch(input, init);
  };
}

const noop = (): void => {};
const asyncNoop = async (): Promise<void> => {};
document.body.classList.add('ir-table-look');

function Fixture(): React.JSX.Element {
  const queryClient = useQueryClient();
  React.useEffect(() => {
    if (!params.has('party')) return;
    queryClient.setQueryData(['session-companions', null], {
      companions: ['Mira Stone', 'Tamsin Reed'].map((name, index) => ({
        id: `companion-${index}`,
        characterId: `fixture-companion-${index}`,
        name,
        class: 'Fighter',
        level: 1,
        portraitUrl: null,
        controller: 'ai',
      })),
    });
  }, [queryClient]);
  React.useEffect(() => {
    Object.assign(window, {
      arriveDmReply: async () => {
        story.push(
          {
            ...dmRow(2, 'I open the door.'),
            speaker_type: 'player',
          },
          dmRow(3, longReply('FIRSTLINE-TWO the door swings inward.')),
        );
        await queryClient.invalidateQueries({ queryKey: ['messages'] });
      },
      // Any rows, in the stored shape. A row with a known id replaces the stored one.
      arriveRows: async (rows: typeof story) => {
        for (const row of rows) {
          const at = story.findIndex((known) => known.id === row.id);
          if (at === -1) story.push(row);
          else story[at] = row;
        }
        await queryClient.invalidateQueries({ queryKey: ['messages'] });
      },
      // An engine line by itself, as an enemy turn or an initiative result arrives.
      arriveEngineLine: async () => {
        story.push({ ...dmRow(4, 'Initiative is rolled.'), speaker_type: 'system' });
        await queryClient.invalidateQueries({ queryKey: ['messages'] });
      },
    });
  }, [queryClient]);
  const { requestDiceRoll } = useGame();
  const { dispatch: campaignDispatch } = useCampaign();
  const combatFixture = new URLSearchParams(window.location.search).get('combat') === 'true';
  React.useEffect(() => {
    campaignDispatch({
      type: 'UPDATE_CAMPAIGN',
      payload: {
        name: 'Abyssal Descent',
        description: 'Find the basalt path',
        difficulty_level: 'medium',
      },
    });
  }, [campaignDispatch]);
  React.useEffect(() => {
    if (new URLSearchParams(window.location.search).get('roll') === 'true') {
      requestDiceRoll({
        requestType: 'skill_check',
        description: 'Strength (Athletics)',
        rollConfig: { dieType: 20, count: 1, modifier: 5 },
        dc: 12,
        combatCheckRoll: true,
      });
    }
  }, [requestDiceRoll]);
  const [left, setLeft] = React.useState(window.innerWidth < 700);
  const [right, setRight] = React.useState(window.innerWidth < 700);
  return (
    <div className="ir-app">
      <GameLayout
        sessionId="layout-session"
        campaignIdForHandler={null}
        characterIdForHandler={null}
        sessionData={
          {
            id: 'layout-session',
            turn_count: 1,
            current_scene_description: 'The rope hangs over a dark chasm.',
          } as never
        }
        updateGameSessionState={asyncNoop}
        isLeftCollapsed={left}
        isRightCollapsed={right}
        setIsLeftCollapsed={setLeft}
        setIsRightCollapsed={setRight}
        showSceneBlurb={false}
        onSceneBlurbToggle={noop}
        combatMode={combatFixture}
        showTracker={false}
        setShowTracker={noop}
        isCombatDetected={combatFixture}
        isGeneratingGreeting={false}
        innerHandleAIResponse={asyncNoop}
        isDM={false}
        spellCastHandlerRef={{ current: null }}
        contentWarnings={[]}
        comfortLevel="pg13"
        showSafetyInfo={false}
      />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <HelmetProvider>
    <AuthProvider>
      <TRPCProvider>
        <CharacterProvider
          initialCharacter={
            {
              id: 'fixture-hero',
              name: 'The Scholar',
              level: 1,
              race: { name: 'Human', speed: 30 },
              class: { name: 'Wizard', hitDie: 6 },
              character_stats: { current_hit_points: 7, max_hit_points: 7, armor_class: 11 },
            } as never
          }
        >
          <CampaignProvider>
            <MemoryRouter>
              <TooltipProvider>
                <GameProviders sessionId="layout-session" starterCampaignId={null}>
                  <Fixture />
                </GameProviders>
              </TooltipProvider>
            </MemoryRouter>
          </CampaignProvider>
        </CharacterProvider>
      </TRPCProvider>
    </AuthProvider>
  </HelmetProvider>,
);

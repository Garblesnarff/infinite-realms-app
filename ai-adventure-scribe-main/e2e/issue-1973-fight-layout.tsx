import React from 'react';
import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';

import { FIGHT_HERO_ID, FIGHT_SESSION, STORY_MAP_CAMPAIGN } from './issue-1973-fight-wire';
import { describeAttackRoll } from '../shared/describe-attack-roll';
import { TooltipProvider } from '../src/components/ui/tooltip';
import { AuthProvider } from '../src/contexts/AuthContext';
import { CampaignProvider, useCampaign } from '../src/contexts/CampaignContext';
import { CharacterProvider } from '../src/contexts/CharacterContext';
import { useGame } from '../src/contexts/GameContext';
import { GameLayout } from '../src/features/game-session/components/game/game-content/GameLayout';
import GameProviders from '../src/features/game-session/components/game/GameProviders';
import { TRPCProvider } from '../src/infrastructure/api';
import { userDataApi } from '../src/services/user-data-api';
import { dismissAiVoiceNotice } from '../src/services/voice/voice-mode-store';
import { transformCharacterData } from '../src/utils/character/data-transformers';
import '../src/index.css';

/**
 * #1973: the game screen in a fight, as Hark saw it on prod at 1920x959 with the Table look on.
 * A level-1 warlock at 4/10 hit points with the starting weapons, two enemies, a story with full
 * DM paragraphs and engine lines. The fight itself comes from the active-combat read, stubbed by
 * the spec with `issue-1973-fight-wire.ts`. `?roll=attack` opens the player's attack roll as the
 * roll host asks for it (`use-player-roll-host.ts`).
 */
const params = new URLSearchParams(window.location.search);
/** ?map=region: a starter campaign, whose region map the spec answers (#2137). */
const STARTER = params.get('map') === 'region';
/** ?mode=explore: the game between fights, with no turn bar (#2137). */
const EXPLORING = params.get('mode') === 'explore';
/** ?spells=true: the hero has spells, so the bar has its Cast button (#2337). */
const CASTER = params.get('spells') === 'true';
/** ?opening=true: the first scene is being written, and no line stands on the page yet (#2337). */
const OPENING = params.get('opening') === 'true';

// The hero goes through the client's real row mapper, the one the character GET feeds.
const hero = transformCharacterData(
  {
    id: FIGHT_HERO_ID,
    user_id: 'fixture-user',
    name: 'The Pact-Bound',
    race: 'Human',
    class: 'Warlock',
    level: 1,
    background: 'Sage',
    ...(CASTER ? { cantrips: 'Eldritch Blast', known_spells: 'Hex, Armor of Agathys' } : {}),
  } as never,
  {
    strength: 8,
    dexterity: 14,
    constitution: 14,
    intelligence: 12,
    wisdom: 10,
    charisma: 18,
    armor_class: 12,
    speed: 30,
    max_hit_points: 10,
    current_hit_points: 4,
  },
  [
    { id: 'crossbow-light', item_name: 'Crossbow, light', item_type: 'weapon', equipped: true },
    { id: 'dagger', item_name: 'Dagger', item_type: 'weapon', quantity: 2, equipped: true },
    { id: 'leather-armor', item_name: 'Leather armor', item_type: 'armor', equipped: true },
  ],
);

const lines: Array<[string, string]> = [
  [
    'dm',
    'The stair ends at a ledge of black basalt. Below it the Infinite Chasm breathes cold air up past your face, and somewhere far down a bell rings once and stops. Two thin shapes unfold from the shadow of the arch, their grey skin pulled tight over long bones.',
  ],
  ['player', 'I keep my back to the wall and load the crossbow.'],
  [
    'dm',
    'The nearer figure tilts its head at the click of the bolt. It does not breathe. When it moves it moves all at once, a long step that eats half the ledge, and its hand opens into fingers too many joints long.',
  ],
  ['dm', '⚙️ Engine: The Gaunt Figure 2 rolled 9 + 3 = 12 vs AC 12 — HIT. 6 damage.'],
  [
    'dm',
    'The claws rake across your shoulder and the cold goes in with them. Your arm is slow to answer, but the crossbow is still in your hand, and the first figure has stopped at the edge of the light as if it is waiting for the second.',
  ],
  ['player', 'I shoot the first one.'],
  ['dm', '⚙️ Engine: You rolled 15 + 4 = 19 vs AC 13 — HIT. 5 piercing damage.'],
  [
    'dm',
    'The bolt takes The Gaunt Figure 1 high in the chest. It rocks back a step and looks down at the shaft, then up at you, and for the first time it makes a sound: a dry click from somewhere deep in its throat.',
  ],
];
// ?story=first: the first page of a new game, one DM text and nothing else (#2402).
const FIRST_PAGE = params.get('story') === 'first';
const story = (OPENING ? [] : FIRST_PAGE ? lines.slice(0, 1) : lines).map(
  ([speaker_type, message], index) => ({
    id: `message-${index}`,
    speaker_type,
    message,
    timestamp: `2026-12-13T05:00:${String(index).padStart(2, '0')}.000Z`,
    sequence_number: index + 1,
    // ?place=<name>: the DM's last words carry the place, which the plaque shows out of a fight.
    context:
      index === lines.length - 1 && params.get('place') ? { location: params.get('place') } : {},
  }),
);
userDataApi.listSessionMessages = async () => ({
  messages: story,
  total: story.length,
  hasMore: false,
});

const noop = (): void => {};
const asyncNoop = async (): Promise<void> => {};
document.body.classList.add('ir-table-look');
// Hark was on a retest: the first-run AI-voice note was answered long ago. ?note=true: a first visit.
if (params.get('note') !== 'true') dismissAiVoiceNotice();

function Fixture(): React.JSX.Element {
  const { requestDiceRoll } = useGame();
  const { dispatch: campaignDispatch } = useCampaign();
  React.useEffect(() => {
    campaignDispatch({
      type: 'UPDATE_CAMPAIGN',
      payload: {
        name: params.get('adventure') ?? 'Abyssal Descent',
        // ?objective=long: a starter copy's stored story, about 500 characters (#1974): the
        // Journal Objective must be readable in full.
        description:
          params.get('objective') === 'long'
            ? 'A caving trip goes wrong when the rope gives way and the party falls into a cave system no map shows. ' +
              'The walls are basalt, the water runs warm, and something moves in the dark below the ledge. ' +
              'Old marks on the stone point down, not up. The players must uncover who carved them, why the ' +
              'tunnels were sealed, and what still waits at the bottom, before their light runs out and the ' +
              'only way out is through. END-OF-OBJECTIVE'
            : 'Find the basalt path',
        difficulty_level: 'medium',
      },
    });
  }, [campaignDispatch]);
  React.useEffect(() => {
    // ?roll=damage: the damage of that attack, with more than one die (#2137).
    if (params.get('roll') === 'damage') {
      requestDiceRoll({
        requestType: 'damage',
        description: 'Crossbow, light damage against The Gaunt Figure 1',
        rollConfig: { dieType: 6, count: 2, modifier: 3 },
      });
      return;
    }
    if (params.get('roll') !== 'attack') return;
    const spec = {
      kind: 'weapon' as const,
      weaponName: 'Crossbow, light',
      targetLabel: 'The Gaunt Figure 1',
      attackBonus: 4,
      targetAc: 13,
    };
    requestDiceRoll({
      requestType: 'attack',
      description: describeAttackRoll(spec as never),
      rollConfig: { dieType: 20, count: 1, modifier: spec.attackBonus },
      ac: spec.targetAc,
      combatAttackRoll: true,
    });
  }, [requestDiceRoll]);
  const [left, setLeft] = React.useState(false);
  const [right, setRight] = React.useState(false);
  // The spec sends `fixture-fight-over` when the fight must end (#2337).
  const [fighting, setFighting] = React.useState(!EXPLORING);
  React.useEffect(() => {
    const end = (): void => setFighting(false);
    window.addEventListener('fixture-fight-over', end);
    return () => window.removeEventListener('fixture-fight-over', end);
  }, []);
  return (
    <div className="ir-app">
      <GameLayout
        sessionId={FIGHT_SESSION}
        campaignIdForHandler={STARTER ? STORY_MAP_CAMPAIGN : null}
        characterIdForHandler={FIGHT_HERO_ID}
        sessionData={
          {
            id: FIGHT_SESSION,
            turn_count: 4,
            ...(STARTER ? { starter_campaign_id: STORY_MAP_CAMPAIGN } : {}),
            current_scene_description: 'A basalt ledge over the Infinite Chasm.',
          } as never
        }
        updateGameSessionState={asyncNoop}
        isLeftCollapsed={left}
        isRightCollapsed={right}
        setIsLeftCollapsed={setLeft}
        setIsRightCollapsed={setRight}
        showSceneBlurb={false}
        onSceneBlurbToggle={noop}
        combatMode={fighting}
        showTracker={false}
        setShowTracker={noop}
        isCombatDetected={fighting}
        isGeneratingGreeting={OPENING}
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
        <CharacterProvider initialCharacter={hero}>
          <CampaignProvider>
            <MemoryRouter>
              <TooltipProvider>
                <GameProviders sessionId={FIGHT_SESSION} starterCampaignId={null}>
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

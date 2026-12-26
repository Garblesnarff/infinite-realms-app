import React from 'react';
import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';

import WizardContent from '../src/components/character-creation/wizard/WizardContent';
import { TooltipProvider } from '../src/components/ui/tooltip';
import { AuthProvider } from '../src/contexts/AuthContext';
import { CampaignProvider } from '../src/contexts/CampaignContext';
import { CharacterProvider } from '../src/contexts/CharacterContext';
import { MemoizedCampaignCard } from '../src/features/campaign/components/list/campaign-card';
import { CharacterListHeroHeader } from '../src/features/character/components/list/CharacterListHeroHeader';
import { TRPCProvider } from '../src/infrastructure/api';
import AppNotFound from '../src/routes/AppNotFound';
import { localSpellService } from '../src/services/localSpellService';
import { spellApi } from '../src/services/spellApi';
import { userDataApi } from '../src/services/user-data-api';
import { transformCharacterData } from '../src/utils/character/data-transformers';
import '../src/index.css';

/**
 * #2337: the real hero wizard at `?step=N`, with a level-1 wizard who has not picked skills or
 * languages yet. `?view=heroes` is the head of the Characters page, `?view=card` a campaign card and
 * `?view=lost` the page for an unknown address.
 */
const params = new URLSearchParams(window.location.search);
const hero = {
  ...transformCharacterData(
    {
      id: 'fixture-hero',
      user_id: 'fixture-user',
      name: 'Mira',
      race: 'Human',
      class: 'Wizard',
      level: 1,
      background: 'Sage',
    } as never,
    {
      strength: 8,
      dexterity: 14,
      constitution: 14,
      intelligence: 16,
      wisdom: 10,
      charisma: 10,
    } as never,
    [],
  ),
  skillProficiencies: [],
  languages: [],
  personalityTraits: [],
};

userDataApi.getCampaign = async () => ({}) as never;
const card = {
  id: 'fixture-campaign',
  name: 'Abyssal Descent',
  description: 'The rope is slick with cold water, and something below the ledge waits. '.repeat(6),
  genre: 'horror',
  difficulty_level: 'medium',
  campaign_length: 'full',
  tone: 'dark',
};
const views: Record<string, React.JSX.Element> = {
  heroes: <CharacterListHeroHeader onCreateNew={() => undefined} />,
  card: (
    <div className="px-4 py-24">
      <MemoizedCampaignCard campaign={card as never} />
    </div>
  ),
};
const view = params.get('view') ?? '';

// The page has no sign-in, so the spell steps read the app's own offline list at once.
spellApi.getClassSpells = (name, level) => localSpellService.getClassSpells(name, level);

document.body.classList.add('ir-table-look');
createRoot(document.getElementById('root')!).render(
  <HelmetProvider>
    <MemoryRouter initialEntries={[`/app/characters/create?step=${params.get('step') ?? '0'}`]}>
      <TRPCProvider>
        <AuthProvider>
          <TooltipProvider>
            {view === 'lost' ? (
              <AppNotFound homeTo="/" homeLabel="Home" />
            ) : (
              <main className="ir-app min-h-screen">
                {views[view] ?? (
                  <CharacterProvider initialCharacter={hero as never}>
                    <CampaignProvider>
                      <WizardContent />
                    </CampaignProvider>
                  </CharacterProvider>
                )}
              </main>
            )}
          </TooltipProvider>
        </AuthProvider>
      </TRPCProvider>
    </MemoryRouter>
  </HelmetProvider>,
);

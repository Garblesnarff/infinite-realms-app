import React from 'react';
import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';

import WizardContent from '../src/components/character-creation/wizard/WizardContent';
import { TooltipProvider } from '../src/components/ui/tooltip';
import { AuthProvider } from '../src/contexts/AuthContext';
import { CampaignProvider } from '../src/contexts/CampaignContext';
import { CharacterProvider } from '../src/contexts/CharacterContext';
import { CharacterListHeroHeader } from '../src/features/character/components/list/CharacterListHeroHeader';
import { TRPCProvider } from '../src/infrastructure/api';
import { localSpellService } from '../src/services/localSpellService';
import { spellApi } from '../src/services/spellApi';
import { transformCharacterData } from '../src/utils/character/data-transformers';
import '../src/index.css';

/**
 * #2337: the real hero wizard at `?step=N`, with a level-1 wizard who has not picked skills or
 * languages yet, and with `?view=heroes` the head of the Characters page.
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

// The page has no sign-in, so the spell steps read the app's own offline list at once.
spellApi.getClassSpells = (name, level) => localSpellService.getClassSpells(name, level);

document.body.classList.add('ir-table-look');
createRoot(document.getElementById('root')!).render(
  <HelmetProvider>
    <MemoryRouter initialEntries={[`/app/characters/create?step=${params.get('step') ?? '0'}`]}>
      <TRPCProvider>
        <AuthProvider>
          <TooltipProvider>
            <main className="ir-app min-h-screen">
              {params.get('view') === 'heroes' ? (
                <CharacterListHeroHeader onCreateNew={() => undefined} />
              ) : (
                <CharacterProvider initialCharacter={hero as never}>
                  <CampaignProvider>
                    <WizardContent />
                  </CampaignProvider>
                </CharacterProvider>
              )}
            </main>
          </TooltipProvider>
        </AuthProvider>
      </TRPCProvider>
    </MemoryRouter>
  </HelmetProvider>,
);

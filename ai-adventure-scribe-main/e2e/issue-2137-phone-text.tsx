import React from 'react';
import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';

import { CampaignTitleOverlay } from '../src/components/campaigns/CampaignTitleOverlay';
import { Button } from '../src/components/ui/button';
import { TooltipProvider } from '../src/components/ui/tooltip';
import { AuthProvider } from '../src/contexts/AuthContext';
import { HeroFan } from '../src/features/campaigns/table/HeroFan';
import { NarrationSpeedControl } from '../src/features/game-session/components/chat/message-list/NarrationSpeedControl';
import { mapTemplateRow } from '../src/hooks/use-starter-character-templates';
import { TRPCProvider } from '../src/infrastructure/api';
import Navigation from '../src/shared/components/layout/navigation';
import '../src/index.css';

/**
 * #2137: the small text and the small controls that the phone walk found, each from its real
 * component: the app's top bar (signed in on the free plan, answered by the spec), the narration
 * speeds, a campaign card's title and the hero cards. The heroes go through the client's real
 * row mapper.
 */
const templates = ['The Pact-Bound', 'The Rope-Master'].map((name, index) =>
  mapTemplateRow({
    id: `hero-${index}`,
    starter_campaign_id: 'fixture-campaign',
    template_key: `hero-${index}`,
    name,
    tagline: 'A voice below already knows your name.',
    race: 'Hill Dwarf',
    subrace: null,
    class: 'Warlock',
    subclass: null,
    background: null,
    level: 1,
    ability_scores: {
      strength: 14,
      dexterity: 12,
      constitution: 15,
      intelligence: 10,
      wisdom: 11,
      charisma: 9,
    },
    personality: {},
    skills: [],
    languages: [],
    equipment: [],
    adapted_backstory: null,
    campaign_hook: null,
    portrait_url: null,
    card_image_url: null,
    portrait_prompt: null,
    display_order: index,
    spells: null,
  }),
);

document.body.classList.add('ir-table-look');
createRoot(document.getElementById('root')!).render(
  <HelmetProvider>
    <MemoryRouter initialEntries={['/app']}>
      <TRPCProvider>
        <AuthProvider>
          <TooltipProvider>
            <div className="ir-app min-h-screen">
              <Navigation />
              <main className="space-y-6 p-4">
                <NarrationSpeedControl />
                <CampaignTitleOverlay title="Abyssal Descent" />
                <HeroFan
                  templates={templates}
                  vitals={() => ({ hp: 10, ac: 14 })}
                  disabled={false}
                  signedIn
                  onPlay={() => undefined}
                />
                <Button variant="ir-gold">Sign in</Button>
              </main>
            </div>
          </TooltipProvider>
        </AuthProvider>
      </TRPCProvider>
    </MemoryRouter>
  </HelmetProvider>,
);

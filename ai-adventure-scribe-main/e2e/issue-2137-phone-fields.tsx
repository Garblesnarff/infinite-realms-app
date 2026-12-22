import React from 'react';
import { createRoot } from 'react-dom/client';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';

import { IRPanel } from '../src/components/ui/ir-primitives';
import { TooltipProvider } from '../src/components/ui/tooltip';
import { AuthProvider } from '../src/contexts/AuthContext';
import CharacterSheetTabs from '../src/features/character/components/sheet/character-sheet-tabs';
import { ACCOUNT_UPGRADE_PRICE } from '../src/hooks/use-account-billing';
import { TRPCProvider } from '../src/infrastructure/api';
import { AccountPlanCard } from '../src/pages/account/AccountPlanCard';
import { transformCharacterData } from '../src/utils/character/data-transformers';
import '../src/index.css';

/**
 * #2137: two rows of controls that were cut on a 360 px phone. Each sits in the same containers
 * as on its page: the plan card of AccountPage.tsx with the real price label, and the Main tab of
 * character-sheet.tsx. The hero goes through the client's real row mapper, the one the character
 * GET feeds.
 */
const hero = transformCharacterData(
  {
    id: 'fixture-hero',
    user_id: 'fixture-user',
    name: 'The Pact-Bound',
    race: 'Human',
    class: 'Warlock',
    level: 1,
    background: 'Sage',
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
    current_hit_points: 7,
  },
  [{ id: 'dagger', item_name: 'Dagger', item_type: 'weapon', quantity: 2, equipped: true }],
);

const noop = (): void => {};
document.body.classList.add('ir-table-look');
createRoot(document.getElementById('root')!).render(
  <HelmetProvider>
    <MemoryRouter>
      <TRPCProvider>
        <AuthProvider>
          <TooltipProvider>
            <div className="ir-app min-h-screen">
              <div className="max-w-4xl mx-auto px-4 py-8 relative">
                <AccountPlanCard
                  isPro={false}
                  subscription={null}
                  loading={false}
                  upgradePriceLabel={ACCOUNT_UPGRADE_PRICE.label}
                  onUpgrade={noop}
                  onManageSubscription={noop}
                />
              </div>
              <div className="container mx-auto px-4 py-8">
                <IRPanel className="p-6">
                  <CharacterSheetTabs character={hero} onCharacterUpdate={async () => {}} />
                </IRPanel>
              </div>
            </div>
          </TooltipProvider>
        </AuthProvider>
      </TRPCProvider>
    </MemoryRouter>
  </HelmetProvider>,
);

import { Plus } from 'lucide-react';
import React from 'react';

import { ImportCharacterButton } from './ImportCharacterButton';

import { Button } from '@/components/ui/button';

interface CharacterListHeroHeaderProps {
  onCreateNew: () => void;
  disabled?: boolean;
}

export const CharacterListHeroHeader: React.FC<CharacterListHeroHeaderProps> = ({
  onCreateNew,
  disabled = false,
}) => (
  <div className="relative py-8 px-4 max-lg:pt-0 lg:bg-[url('/character_page_hero_header.png')] lg:bg-cover lg:bg-[position:50%_36%] lg:bg-no-repeat lg:py-24">
    {/* The picture has a black bar above and below its middle, and its title is in the picture. On a
        small screen only the middle shows, and the text stands under it (#2337). */}
    <div className="-mx-4 mb-6 aspect-[1024/380] bg-[url('/character_page_hero_header.png')] bg-[length:100%_auto] bg-[position:50%_48.8%] lg:hidden"></div>
    <div className="absolute inset-0 hidden bg-black/20 lg:block"></div>
    <div className="relative max-w-7xl mx-auto text-center">
      <div className="mb-14 h-28 max-lg:hidden"></div>
      <p className="text-lg lg:text-xl text-white/90 mb-6 lg:mb-8 max-w-2xl mx-auto drop-shadow-md">
        Select a character to embark on epic adventures or forge a new legend
      </p>
      <div className="flex flex-wrap justify-center gap-3">
        <Button
          onClick={onCreateNew}
          variant="fantasy"
          className="flex items-center gap-2 shadow-lg"
          disabled={disabled}
        >
          <Plus className="w-4 h-4" />
          Forge New Hero
        </Button>
        <ImportCharacterButton />
      </div>
    </div>
  </div>
);

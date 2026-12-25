/** #2137: the picture behind a genre card while its art loads has no "loading" words in it. */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { CompactGenreCard } from './CompactGenreCard';
import { GridGenreCard } from './GridGenreCard';
import { ListGenreCard } from './ListGenreCard';

import { RadioGroup } from '@/components/ui/radio-group';
import { GENRES } from '@/features/campaign/data/genres';

const genre = GENRES.find((item) => item.backgroundImage)!;
const common = { genre, isSelected: false, onGenreChange: () => undefined };

describe('genre card backup picture (#2137)', () => {
  it.each([
    ['grid', <GridGenreCard {...common} hovered={null} setHovered={() => undefined} />],
    ['list', <ListGenreCard {...common} />],
    ['compact', <CompactGenreCard {...common} />],
  ])('is the neutral picture on the %s card', (_name, card) => {
    render(<RadioGroup>{card}</RadioGroup>);
    const background = screen.getByTitle(genre.label).style.backgroundImage;
    expect(background).toContain(genre.backgroundImage);
    expect(background).toContain('/card-placeholder.svg');
    expect(background).not.toContain('campaign-background-placeholder');
  });

  it('the picture with the words is gone', () => {
    expect(existsSync(resolve(process.cwd(), 'public/campaign-background-placeholder.png'))).toBe(
      false,
    );
  });
});

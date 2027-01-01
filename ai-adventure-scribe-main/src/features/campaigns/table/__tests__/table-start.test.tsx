import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { BOX_COLOURS, BoxedCampaign } from '../BoxedCampaign';
import { HeroFan } from '../HeroFan';
import { tableImageUrl } from '../image-url';

import type { StarterCampaign } from '@/hooks/use-starter-campaigns';

import { mapTemplateRow } from '@/hooks/use-starter-character-templates';

const storageImage = `${window.location.origin}/storage/v1/object/public/campaign-images/cover.png`;
const campaign: StarterCampaign = {
  id: 'campaign',
  slug: 'test',
  title: 'The Chasm',
  tagline: null,
  genre: ['horror'],
  tone: [],
  difficulty: 'Hard',
  levelRange: '1',
  estimatedSessions: null,
  premise: 'A descent.',
  creativeBrief: null,
  overview: null,
  isComplete: true,
  isPublished: true,
  isFeatured: false,
  coverImageUrl: storageImage,
  bannerImageUrl: null,
};
const hero = (id: string, name: string) =>
  mapTemplateRow({
    id,
    starter_campaign_id: campaign.id,
    template_key: id,
    name,
    race: 'Human',
    class: 'Fighter',
    level: 1,
    ability_scores: {
      strength: 15,
      dexterity: 12,
      constitution: 14,
      intelligence: 10,
      wisdom: 10,
      charisma: 10,
    },
    personality: {},
    skills: [],
    languages: [],
    equipment: [],
    card_image_url: storageImage,
  });

describe('Table start screens', () => {
  it('requests bounded public images and rejects unsupported originals', () => {
    expect(tableImageUrl(storageImage, 360, 540)).toContain('/storage/v1/render/image/public/');
    expect(tableImageUrl(storageImage, 360, 540)).toContain('width=360');
    expect(tableImageUrl('/unknown/original.png', 360, 540)).toBeNull();
  });

  it('shows the campaign hook, difficulty default and its existing route', () => {
    render(
      <MemoryRouter>
        <BoxedCampaign campaign={campaign} />
      </MemoryRouter>,
    );
    expect(screen.getByText('A descent.')).toBeInTheDocument();
    fireEvent.error(screen.getByAltText('The Chasm cover art'));
    expect(screen.getByRole('img', { name: 'The Chasm artwork coming soon' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Hard difficulty: dice roll targets start hidden (adjustable in Settings → Table).',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Explore The Chasm campaign' })).toHaveAttribute(
      'href',
      '/explore/test',
    );
  });

  it.each([
    ['easy', 'Easy', 'visible'],
    ['Medium', 'Medium', 'visible'],
    ['HARD', 'Hard', 'hidden'],
    ['deadly', 'Deadly', 'hidden'],
    ['unknown', 'Medium', 'visible'],
  ])('words %s difficulty consistently', (difficulty, label, state) => {
    render(
      <MemoryRouter>
        <BoxedCampaign campaign={{ ...campaign, difficulty }} />
      </MemoryRouter>,
    );
    expect(
      screen.getByText(
        `${label} difficulty: dice roll targets start ${state} (adjustable in Settings → Table).`,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(label, { exact: true })).toHaveClass('normal-case');
  });

  it('renders the difficulty tag and the genre chips in title case', () => {
    render(
      <MemoryRouter>
        <BoxedCampaign campaign={campaign} />
      </MemoryRouter>,
    );
    const word = screen.getByText('Hard', { exact: true });
    expect(word).toHaveClass('normal-case');
    // #1460 title case, #1521: genre chips capitalise their stored text, not uppercase it.
    expect(screen.getByText('horror')).toHaveClass('capitalize');
    expect(screen.getByText('horror')).not.toHaveClass('uppercase');
  });

  it('keeps the box text pairs at 7:1 or more and renders those colours', () => {
    const luminance = (hex: string): number => {
      const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      const [r, g, b] = channels.map((c) =>
        c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string): number => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const c = BOX_COLOURS;
    // Tags over cover art sit on a solid backing (#1484 strategist FIX 6814798818).
    expect(ratio(c.hard, c.tagBacking)).toBeGreaterThanOrEqual(7);
    expect(ratio(c.gold, c.tagBacking)).toBeGreaterThanOrEqual(7);
    expect(ratio(c.tagText, c.tagBacking)).toBeGreaterThanOrEqual(7);
    // Footer and target-numbers line on the darker end of the parchment gradient.
    expect(ratio(c.inkSoft, c.parchmentDark)).toBeGreaterThanOrEqual(7);
    expect(ratio(c.ink, c.parchmentDark)).toBeGreaterThanOrEqual(7);
    // The option prompt in Table look is the parchment ink (--ir-ink, ir-table.css) on both parchment stops.
    const tableInk = '#2a1a0c';
    expect(ratio(tableInk, '#f2e7cd')).toBeGreaterThanOrEqual(7);
    expect(ratio(tableInk, '#dcc79c')).toBeGreaterThanOrEqual(7);

    render(
      <MemoryRouter>
        <BoxedCampaign campaign={campaign} />
      </MemoryRouter>,
    );
    const tag = screen.getByText('Hard', { exact: true });
    expect(tag).toHaveClass('bg-[#070b14]');
    expect(tag).toHaveStyle({ color: c.hard });
    expect(screen.getByText('horror')).toHaveClass('bg-[#070b14]');
    expect(screen.getByText('Level 1 · Ready-made heroes')).toHaveClass('text-[#3d2c18]');
    expect(screen.getByText(/dice roll targets start hidden/)).toHaveClass('text-[#3d2c18]');
  });

  it('prints the level only when the campaign has one', () => {
    const { unmount } = render(
      <MemoryRouter>
        <BoxedCampaign campaign={campaign} />
      </MemoryRouter>,
    );
    expect(screen.getByText('Level 1 · Ready-made heroes')).toBeInTheDocument();
    unmount();
    render(
      <MemoryRouter>
        <BoxedCampaign campaign={{ ...campaign, levelRange: null }} />
      </MemoryRouter>,
    );
    expect(screen.getByText('Ready-made heroes')).toBeInTheDocument();
    expect(screen.queryByText(/Level/)).toBeNull();
  });

  it('moves the hero selection with arrows and starts the selected hero once', () => {
    const onPlay = vi.fn();
    const first = hero('one', 'One');
    const second = hero('two', 'Two');
    render(
      <HeroFan
        vitals={() => ({ hp: 12, ac: 15 })}
        templates={[first, second]}
        disabled={false}
        signedIn
        onPlay={onPlay}
      />,
    );
    const choice = screen.getByRole('button', { name: 'Choose One' });
    expect(choice).toHaveTextContent('HP 12 · AC 15');
    fireEvent.error(choice.querySelector('img')!);
    expect(choice.querySelector('img')).toBeNull();
    expect(choice).toHaveAttribute('aria-pressed', 'true');
    expect(choice).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('button', { name: 'Choose Two' })).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(choice, { key: 'ArrowRight' });
    expect(screen.getByRole('button', { name: 'Choose Two' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Choose Two' })).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('button', { name: 'Choose Two' })).toHaveFocus();
    expect(choice).toHaveAttribute('tabindex', '-1');
    fireEvent.click(screen.getByRole('button', { name: 'Play as Two' }));
    expect(onPlay).toHaveBeenCalledTimes(1);
    expect(onPlay).toHaveBeenCalledWith(second, false, undefined);
  });
  it.each([true, false])(
    'uses the typed play name and blocks an invalid one (signed in: %s)',
    (signedIn) => {
      const onPlay = vi.fn();
      const first = hero('one', 'One');
      const label = signedIn ? 'Play as' : 'Sign in to play as';
      render(
        <HeroFan
          vitals={() => ({ hp: 12, ac: 15 })}
          templates={[first]}
          disabled={false}
          signedIn={signedIn}
          onPlay={onPlay}
        />,
      );
      const field = screen.getByLabelText('Name your hero');
      fireEvent.change(field, { target: { value: 'Mara' } });
      fireEvent.click(screen.getByRole('button', { name: `${label} Mara` }));
      expect(onPlay).toHaveBeenLastCalledWith(first, false, 'Mara');
      fireEvent.change(field, { target: { value: 'R2-D2' } });
      expect(screen.getByRole('button', { name: `${label} One` })).toBeDisabled();
      expect(screen.getByRole('alert')).toHaveTextContent('letters, spaces, apostrophes');
    },
  );
  it('marks the chosen hero in words, and only that one (#2402)', () => {
    render(
      <HeroFan
        templates={[hero('ada', 'Ada'), hero('bram', 'Bram')]}
        disabled={false}
        signedIn
        vitals={() => ({ hp: 10, ac: 12 })}
        onPlay={vi.fn()}
      />,
    );
    const ada = screen.getByRole('button', { name: 'Choose Ada' });
    const bram = screen.getByRole('button', { name: 'Choose Bram' });
    expect(ada).toHaveTextContent('Chosen');
    fireEvent.click(bram);
    expect(bram).toHaveTextContent('Chosen');
    expect(bram).toHaveAttribute('aria-pressed', 'true');
    expect(ada).not.toHaveTextContent('Chosen');
    expect(ada).toHaveAttribute('aria-pressed', 'false');
  });

  it('says what "Play as" and "Start new session" do, only when both are there (#2354)', () => {
    const fan = (played: boolean): React.ReactElement => (
      <HeroFan
        vitals={() => ({ hp: 12, ac: 15 })}
        templates={[hero('one', 'One')]}
        disabled={false}
        signedIn
        canStartFresh={() => played}
        onPlay={vi.fn()}
      />
    );
    const line =
      '“Play as One” lets you continue a game in progress. With none, it starts a new one. “Start new session” always makes a new game. Your old games are kept.';
    const { rerender } = render(fan(true));
    expect(screen.getByText(line)).toBeInTheDocument();
    rerender(fan(false));
    expect(screen.queryByText(line)).toBeNull();
  });
  it('states the real hero count under the fan', () => {
    const render1 = render(
      <HeroFan
        vitals={() => ({ hp: 12, ac: 15 })}
        templates={[hero('one', 'One')]}
        disabled={false}
        signedIn
        onPlay={vi.fn()}
      />,
    );
    expect(screen.getByText('One ready-made hero.')).toBeInTheDocument();
    render1.unmount();
    render(
      <HeroFan
        vitals={() => ({ hp: 12, ac: 15 })}
        templates={[hero('one', 'One'), hero('two', 'Two')]}
        disabled={false}
        signedIn
        onPlay={vi.fn()}
      />,
    );
    expect(screen.getByText('Two ready-made heroes. Tap a card to look at it.')).toHaveClass(
      'md:hidden',
    );
    expect(screen.getByText('Two ready-made heroes. Choose your hero.')).toHaveClass(
      'hidden',
      'md:inline',
    );
    expect(screen.getByText('YOUR HERO')).toBeInTheDocument();
  });

  it('keeps heroes available when a template cannot produce vitals', () => {
    const first = hero('one', 'One');
    const second = hero('two', 'Two');
    render(
      <HeroFan
        templates={[first, second]}
        disabled={false}
        signedIn
        onPlay={vi.fn()}
        vitals={(template) => {
          if (template.id === 'one') throw new Error('invalid class');
          return { hp: 12, ac: 15 };
        }}
      />,
    );
    expect(screen.getByRole('button', { name: 'Choose One' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose Two' })).toHaveTextContent('HP 12 · AC 15');
  });

  // #1974: five heroes share one grid. Tilt and overlap used to slice a card.
  describe('HeroFan fits every card (#1974)', () => {
    it('lays cards in a five-column grid with no tilt or overlap', () => {
      render(
        <HeroFan
          vitals={() => ({ hp: 12, ac: 15 })}
          templates={[
            hero('one', 'One'),
            hero('two', 'Two'),
            hero('three', 'Three'),
            hero('four', 'Four'),
            hero('five', 'Five'),
          ]}
          disabled={false}
          signedIn
          onPlay={vi.fn()}
        />,
      );
      const row = screen.getByRole('group', { name: 'Choose your hero' });
      expect(row).toHaveClass('grid', 'lg:grid-cols-5');
      expect(row).not.toHaveClass('overflow-x-auto');
      const cards = screen.getAllByRole('button', { name: /^Choose / });
      expect(cards).toHaveLength(5);
      for (const card of cards) {
        expect(card.style.marginLeft).toBe('');
        expect(card.getAttribute('style') ?? '').not.toMatch(/rotate|translate/);
        expect(card).toHaveClass('w-full', 'min-w-0');
      }
    });
  });
});

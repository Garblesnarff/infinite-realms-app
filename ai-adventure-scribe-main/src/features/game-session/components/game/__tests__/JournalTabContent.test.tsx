import { render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';

import { JOURNAL_FACT_LINE_LIMIT } from '../../../../../../shared/journal-fact-group';
import { JOURNAL_PEOPLE_WIRE } from '../../../../../../shared/test-fixtures/journal-people-wire';
import { JOURNAL_PLACES_WIRE } from '../../../../../../shared/test-fixtures/journal-places-wire';
import {
  JERSEY_DEVIL_OBJECTIVE,
  RETEST_X_PEOPLE,
  RETEST_X_STORY_FACT,
} from '../../../../../../shared/test-fixtures/journal-retest-x';
import { RETEST_Z_EXTRACTOR_PLACES } from '../../../../../../shared/test-fixtures/journal-retest-z';
import { JournalTabContent } from '../JournalTabContent';

import type { JournalFact, JournalHandoutEntry } from '@/services/user-data-api';

const chronicleSpy = vi.fn();
vi.mock('../chronicle/ChronicleDialog', () => ({
  default: (props: { sessionId: string | null; open: boolean; isFallen?: boolean }) => {
    chronicleSpy(props);
    return props.open ? <div role="dialog">Chronicle for {props.sessionId}</div> : null;
  },
}));

vi.mock('@/contexts/CampaignContext', () => ({
  useOptionalCampaign: vi.fn(),
}));

import { useOptionalCampaign } from '@/contexts/CampaignContext';

const handout = (id: string, sessionNumber: number | null): JournalHandoutEntry => ({
  id,
  sessionId: 'session-1',
  sessionNumber,
  recipient: 'the party',
  mode: 'improvised',
  key: null,
  title: `Handout ${id}`,
  body: `Content ${id}`,
  giver: 'the DM',
  assetPath: null,
  createdAt: new Date().toISOString(),
});

const baseProps = {
  sessionId: 'session-1',
  sessionNotesId: 'notes-1',
  localSessionNotes: '',
  setLocalSessionNotes: vi.fn(),
  handleSaveNotes: vi.fn(),
  notesPlaceholder: 'Type your session notes here...',
  journalEntries: [] as JournalHandoutEntry[],
  journalLoading: false,
};

describe('JournalTabContent (#1429)', () => {
  it('renders handouts grouped by session, the objective, notes and the Story so far link', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue({
      state: { campaign: { id: 'camp-1', description: 'Find the lost ledger.' } },
    } as never);
    render(
      <JournalTabContent {...baseProps} journalEntries={[handout('h1', 2), handout('h2', null)]} />,
    );

    expect(screen.getByRole('heading', { name: 'Journal' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Handouts' })).toBeInTheDocument();
    expect(screen.getByText('Session 2')).toBeInTheDocument();
    expect(screen.getByText('This campaign')).toBeInTheDocument();
    expect(screen.getByText('Handout h1')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Objective' })).toBeInTheDocument();
    expect(screen.getByText('Find the lost ledger.')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Type your session notes here...')).toBeInTheDocument();
    expect(screen.getByText('Only you can see your notes.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Notes' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Read the chronicle/ })).toBeInTheDocument();
  });

  it('shows repeated deliveries of the same authored handout once per recipient', () => {
    const original: JournalHandoutEntry = {
      ...handout('original', 1),
      mode: 'authored',
      key: 'pinning-order',
      title: 'The Pinning Order',
      recipient: 'Verity Ostrander',
    };
    render(
      <JournalTabContent
        {...baseProps}
        journalEntries={[
          original,
          { ...original, id: 'repeat' },
          { ...original, id: 'other', recipient: 'Hark' },
        ]}
      />,
    );

    expect(screen.getAllByText('The Pinning Order')).toHaveLength(2);
    expect(screen.getAllByText('Given to Verity Ostrander')).toHaveLength(1);
    expect(screen.getByText('Given to Hark')).toBeInTheDocument();
  });

  it('shows an identical improvised handout once and keeps a revised text', () => {
    const order = { ...handout('first', 1), title: 'The Pinning Order' };
    render(
      <JournalTabContent
        {...baseProps}
        journalEntries={[
          order,
          { ...order, id: 'duplicate' },
          { ...order, id: 'revision', body: 'Amended orders' },
        ]}
      />,
    );

    expect(screen.getAllByText('The Pinning Order')).toHaveLength(2);
    expect(screen.getAllByText('Content first')).toHaveLength(1);
    expect(screen.getByText('Amended orders')).toBeInTheDocument();
  });

  it('lists the facts and items the DM memory holds, grouped, in the order given (#318)', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
    const fact = (id: string, type: JournalFact['type'], content: string): JournalFact => ({
      id,
      type,
      content,
      createdAt: new Date().toISOString(),
    });
    render(
      <JournalTabContent
        {...baseProps}
        journalFacts={[
          fact('f1', 'item', 'Quillon gave the hero a brass thimble etched with a heron.'),
          fact('f2', 'npc', 'Quillon Varr-Hesk, a cook.'),
          fact(
            'f3',
            'quest',
            'Promised to take a sealed letter to the cellar steward by tomorrow dawn.',
          ),
          fact('f4', 'location', 'Old Leeds Manor'),
          fact('f5', 'plot_point', 'The saffron was poisoned by someone on the staff.'),
        ]}
      />,
    );
    expect(screen.getByRole('heading', { name: 'What the story knows' })).toBeInTheDocument();
    for (const label of ['People', 'Items', 'Quests and promises', 'Places', 'Plot']) {
      expect(
        within(screen.getByRole('region', { name: 'What the story knows' })).getByRole('heading', {
          name: label,
        }),
      ).toBeInTheDocument();
    }
    expect(screen.getByText('Quillon Varr-Hesk, a cook.')).toBeInTheDocument();
    expect(
      screen.getByText('Quillon gave the hero a brass thimble etched with a heron.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Promised to take a sealed letter to the cellar steward by tomorrow dawn.'),
    ).toBeInTheDocument();
  });

  it('lists a named place under Places and no narration or dialogue anywhere (#2079)', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
    const fact = (id: string, type: JournalFact['type'], content: string): JournalFact => ({
      id,
      type,
      content,
      createdAt: new Date().toISOString(),
    });
    const ferns = 'Wet ferns brush at your boots, and the ruts beneath them are deep with water.';
    const speech = '"You\'ll have to go out there and find it yourself." The old man points.';
    render(
      <JournalTabContent
        {...baseProps}
        journalFacts={[
          fact('manor', 'location', 'Old Leeds Manor'),
          fact('ferns', 'location', ferns),
          fact('speech', 'location', speech),
          fact('cora', 'npc', 'Cora Vance, editor of the Leeds Point Ledger'),
        ]}
      />,
    );
    const region = screen.getByRole('region', { name: 'What the story knows' });
    expect(within(region).getByRole('heading', { name: 'People' })).toBeInTheDocument();
    expect(within(region).getByRole('heading', { name: 'Places' })).toBeInTheDocument();
    expect(within(region).queryByRole('heading', { name: 'Plot' })).not.toBeInTheDocument();
    expect(within(region).getByText('Old Leeds Manor')).toBeInTheDocument();
    expect(within(region).queryByText(ferns)).not.toBeInTheDocument();
    expect(within(region).queryByText(speech)).not.toBeInTheDocument();
  });

  it('shows one People entry for two rows about the same named person (#2079)', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
    const fact = (id: string, content: string): JournalFact => ({
      id,
      type: 'npc',
      content,
      createdAt: new Date().toISOString(),
    });
    render(
      <JournalTabContent
        {...baseProps}
        journalFacts={[
          fact('a', 'Orville Bracken sets down the rag and nods.'),
          fact('b', 'Orville Bracken'),
          fact('c', 'Josiah Leeds'),
        ]}
      />,
    );
    const region = screen.getByRole('region', { name: 'What the story knows' });
    const list = within(region).getByRole('heading', { name: 'People' }).nextElementSibling;
    expect(list?.querySelectorAll('li')).toHaveLength(2);
    expect(within(region).queryByRole('heading', { name: 'Plot' })).not.toBeInTheDocument();
    expect(within(region).getByText('(1 more note)')).toBeInTheDocument();
  });

  it('shows one Places entry for two spellings of one name, and an identical line once (#2079)', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
    const fact = (id: string, content: string): JournalFact => ({
      id,
      type: 'location',
      content,
      createdAt: new Date().toISOString(),
    });
    render(
      <JournalTabContent
        {...baseProps}
        journalFacts={[
          fact('a', RETEST_Z_EXTRACTOR_PLACES.named[2]),
          fact('b', RETEST_Z_EXTRACTOR_PLACES.named[1]),
          fact('c', 'Old Leeds Manor'),
          fact('d', 'Old Leeds Manor'),
        ]}
      />,
    );
    const region = screen.getByRole('region', { name: 'What the story knows' });
    const list = within(region).getByRole('heading', { name: 'Places' }).nextElementSibling;
    const items = list?.querySelectorAll('li') ?? [];
    expect(items).toHaveLength(2);
    // Two spellings: the newest is the line, the other is a note. The same text twice is no note.
    expect(items[0]).toHaveTextContent('The old ironworks');
    expect(items[0]).toHaveTextContent('(1 more note)');
    expect(items[1]).toHaveTextContent('Old Leeds Manor');
    expect(items[1]).not.toHaveTextContent('more note');
  });

  it('puts the screen-walk action under Plot and keeps the named cook under People (#1974)', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
    const action = 'Fire at the gaunt figure, loose a bolt…';
    const fact = (id: string, type: JournalFact['type'], content: string): JournalFact => ({
      id,
      type,
      content,
      createdAt: new Date().toISOString(),
    });
    render(
      <JournalTabContent
        {...baseProps}
        journalFacts={[
          fact('cook', 'npc', 'Quillon Varr-Hesk, a cook.'),
          fact('shot', 'npc', action),
        ]}
      />,
    );
    const region = screen.getByRole('region', { name: 'What the story knows' });
    const listAfter = (label: string): HTMLElement => {
      const heading = within(region).getByRole('heading', { name: label });
      const list = heading.nextElementSibling;
      expect(list?.tagName).toBe('UL');
      return list as HTMLElement;
    };
    expect(within(listAfter('People')).getByText('Quillon Varr-Hesk, a cook.')).toBeInTheDocument();
    expect(within(listAfter('People')).queryByText(action)).not.toBeInTheDocument();
    expect(within(listAfter('Plot')).getByText(action)).toBeInTheDocument();
  });

  it('ends a cut journal bullet on a whole word with an ellipsis (#1974)', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
    const source =
      'Fire at the gaunt figure, loose a bolt toward the sentry standing beside the broken portcullis tonight';
    expect(source.length).toBeGreaterThan(JOURNAL_FACT_LINE_LIMIT);
    expect(source[JOURNAL_FACT_LINE_LIMIT - 1]).toMatch(/\S/);
    expect(source[JOURNAL_FACT_LINE_LIMIT]).toMatch(/\S/);
    render(
      <JournalTabContent
        {...baseProps}
        journalFacts={[
          {
            id: 'long',
            type: 'plot_point',
            content: source,
            createdAt: new Date().toISOString(),
          },
        ]}
      />,
    );
    const shown = screen.getByText(/Fire at the gaunt figure/).textContent ?? '';
    expect(shown.endsWith('…')).toBe(true);
    const body = shown.slice(0, -1);
    expect(source.startsWith(body)).toBe(true);
    expect(source[body.length]).toMatch(/\s/);
    expect(shown).not.toBe(source);
  });

  it('shows one loading line while the facts load, and one error line when they fail', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
    const { rerender } = render(<JournalTabContent {...baseProps} journalFactsStatus="loading" />);
    expect(screen.getByText('Loading what the story knows...')).toBeInTheDocument();
    rerender(<JournalTabContent {...baseProps} journalFactsStatus="error" />);
    expect(screen.getByText('The journal could not load. Try again later.')).toBeInTheDocument();
    expect(screen.queryByText('Loading what the story knows...')).not.toBeInTheDocument();
  });

  it('shows no facts section when the memory holds none', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
    render(<JournalTabContent {...baseProps} />);
    expect(screen.queryByRole('heading', { name: 'What the story knows' })).not.toBeInTheDocument();
  });

  it('falls back to "Your adventure awaits." when the campaign has no description', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue({
      state: { campaign: { id: 'camp-1' } },
    } as never);
    render(<JournalTabContent {...baseProps} />);
    expect(screen.getByText('Your adventure awaits.')).toBeInTheDocument();
  });

  it('falls back to "Your adventure awaits." when the description is an empty string', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue({
      state: { campaign: { id: 'camp-1', description: '' } },
    } as never);
    render(<JournalTabContent {...baseProps} />);
    expect(screen.getByText('Your adventure awaits.')).toBeInTheDocument();
  });

  it('ends an old 500-character starter copy at a whole sentence (#1974)', () => {
    // The pre-#2011 ingest cut: the first 497 characters and "...", in the middle of a word.
    const oldCopy =
      `${'The rope gave way behind them, so the only way out is through. '.repeat(8)}Inspired by The Descent, D`
        .slice(-497)
        .replace(/^\s/, 'T') // the ingest trimmed the premise
        .concat('...');
    expect(oldCopy).toHaveLength(500);
    vi.mocked(useOptionalCampaign).mockReturnValue({
      state: { campaign: { id: 'abyss', description: oldCopy } },
    } as never);
    render(<JournalTabContent {...baseProps} />);
    const objective = screen.getByRole('region', { name: /^Objective / });
    expect(objective).toHaveTextContent(/only way out is through\.$/);
    expect(objective).not.toHaveTextContent('Inspired by');
  });

  it('hides the objective when there is no campaign', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
    render(<JournalTabContent {...baseProps} />);
    expect(screen.queryByRole('heading', { name: 'Objective' })).not.toBeInTheDocument();
    expect(screen.queryByText('Your adventure awaits.')).not.toBeInTheDocument();
  });

  it('saves notes through the handler the panel passes in', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
    const handleSaveNotes = vi.fn();
    render(<JournalTabContent {...baseProps} handleSaveNotes={handleSaveNotes} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save Notes' }));
    expect(handleSaveNotes).toHaveBeenCalledTimes(1);
  });

  it('shows the empty handouts state and no Story so far link without a session', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
    render(<JournalTabContent {...baseProps} sessionId={undefined} />);
    expect(screen.getByText('No handouts delivered yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Read the chronicle/ })).not.toBeInTheDocument();
  });

  it('forwards isFallen to the chronicle when opened from the Journal', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
    render(<JournalTabContent {...baseProps} isFallen />);
    fireEvent.click(screen.getByRole('button', { name: /Read the chronicle/ }));
    expect(chronicleSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ open: true, isFallen: true }),
    );
  });

  it('does not forward isFallen: true on the living-hero Journal path', () => {
    vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
    render(<JournalTabContent {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: /Read the chronicle/ }));
    const last = chronicleSpy.mock.calls[chronicleSpy.mock.calls.length - 1][0];
    expect(last.isFallen).not.toBe(true);
  });

  describe('Retest X Journal (#1974)', () => {
    const retestFacts: JournalFact[] = [
      ...RETEST_X_PEOPLE.map((content, index) => ({
        id: `p${index + 1}`,
        type: 'npc' as const,
        content,
        createdAt: new Date().toISOString(),
      })),
      {
        id: 'devil',
        type: 'plot_point',
        content: RETEST_X_STORY_FACT,
        createdAt: new Date().toISOString(),
      },
    ];
    const peopleList = (): HTMLElement => {
      const region = screen.getByRole('region', { name: 'What the story knows' });
      const list = within(region).getByRole('heading', { name: 'People' }).nextElementSibling;
      expect(list?.tagName).toBe('UL');
      return list as HTMLElement;
    };

    it('shows each person once: Emma Leeds and Agatha Winter are one entry each', () => {
      vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
      render(<JournalTabContent {...baseProps} journalFacts={retestFacts} />);
      const items = within(peopleList()).getAllByRole('listitem');
      expect(items).toHaveLength(3);
      expect(items.map((item) => item.textContent?.match(/^[^(]+/)?.[0].trim())).toEqual([
        'Emma Leeds',
        'Agatha Winter',
        'Ezra Leeds',
      ]);
      // The newest fact leads the entry, with how many more there are.
      expect(items[0]).toHaveTextContent(/^Emma Leeds \(NPC\) — A heavily pregnant woman/);
      expect(items[0]).toHaveTextContent('(2 more notes)');
      expect(items[1]).toHaveTextContent('(1 more note)');
    });

    it("opens a person's entry in place with the keyboard and shows every fact in full", async () => {
      vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
      const user = userEvent.setup();
      render(<JournalTabContent {...baseProps} journalFacts={retestFacts} />);
      const emma = within(peopleList()).getByRole('button', { name: /^Emma Leeds/ });
      expect(emma).toHaveAttribute('aria-expanded', 'false');
      expect(emma.textContent?.endsWith('…') || emma.textContent?.includes('…')).toBe(true);

      emma.focus();
      await user.keyboard('{Enter}');
      expect(emma).toHaveAttribute('aria-expanded', 'true');
      const shown = Array.from(emma.querySelectorAll('span')).map((span) => span.textContent);
      expect(shown).toEqual([RETEST_X_PEOPLE[0], RETEST_X_PEOPLE[2], RETEST_X_PEOPLE[4]]);
      expect(emma).toHaveAccessibleName(
        [RETEST_X_PEOPLE[0], RETEST_X_PEOPLE[2], RETEST_X_PEOPLE[4]].join(' '),
      );

      await user.keyboard(' ');
      expect(emma).toHaveAttribute('aria-expanded', 'false');
      expect(emma.textContent).not.toContain(RETEST_X_PEOPLE[0]);
    });

    it("opens a cut 'What the story knows' entry in place, reached with Tab", async () => {
      vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
      const user = userEvent.setup();
      render(<JournalTabContent {...baseProps} journalFacts={retestFacts} />);
      const devil = screen.getByRole('button', { name: /^The Jersey Devil — A winged creature/ });
      expect(devil.textContent?.endsWith('…')).toBe(true);
      expect(devil.textContent).not.toBe(RETEST_X_STORY_FACT);
      while (document.activeElement !== devil) await user.tab();
      await user.keyboard('{Enter}');
      expect(devil).toHaveAttribute('aria-expanded', 'true');
      expect(devil).toHaveTextContent(RETEST_X_STORY_FACT);
    });

    it('gives a short single fact no button', () => {
      vi.mocked(useOptionalCampaign).mockReturnValue(undefined as never);
      render(
        <JournalTabContent
          {...baseProps}
          journalFacts={[
            {
              id: 'cook',
              type: 'npc',
              content: 'Quillon Varr-Hesk, a cook.',
              createdAt: new Date().toISOString(),
            },
          ]}
        />,
      );
      expect(within(peopleList()).queryByRole('button')).not.toBeInTheDocument();
      expect(within(peopleList()).getByText('Quillon Varr-Hesk, a cook.')).toBeInTheDocument();
    });

    it('names the Objective with its whole text, not cut in a word', () => {
      vi.mocked(useOptionalCampaign).mockReturnValue({
        state: { campaign: { id: 'jersey', description: JERSEY_DEVIL_OBJECTIVE } },
      } as never);
      render(<JournalTabContent {...baseProps} />);
      const objective = screen.getByRole('region', { name: /^Objective / });
      expect(objective).toHaveAccessibleName(`Objective ${JERSEY_DEVIL_OBJECTIVE}`);
      expect(objective).toHaveTextContent(JERSEY_DEVIL_OBJECTIVE);
    });
  });
});

describe('JournalTabContent visited places (#2079)', () => {
  const placeLines = (): string[] =>
    within(screen.getByRole('heading', { name: 'Places' }).parentElement!)
      .getAllByRole('listitem')
      .map((item) => item.textContent ?? '');

  it('lists visited places newest first, with their rows as notes, then other rows', () => {
    render(
      <JournalTabContent
        {...baseProps}
        journalFacts={JOURNAL_PLACES_WIRE.facts}
        journalPlaces={JOURNAL_PLACES_WIRE.places}
      />,
    );

    expect(placeLines()).toEqual([
      'The Boundary Stones',
      'The Old Leeds Manor(1 more note)',
      'Pine Barrens',
    ]);
    fireEvent.click(screen.getByRole('button', { name: /The Old Leeds Manor/ }));
    expect(screen.getByText(JOURNAL_PLACES_WIRE.facts[1].content)).toBeInTheDocument();
  });

  it('lists a visited place when no memory row exists at all', () => {
    render(<JournalTabContent {...baseProps} journalPlaces={JOURNAL_PLACES_WIRE.places} />);

    expect(placeLines()).toEqual(['The Boundary Stones', 'The Old Leeds Manor']);
  });

  it('shows the rows as before when the response has no places', () => {
    // A server older than the client sends neither `places` nor `entry`.
    const facts = JOURNAL_PLACES_WIRE.facts.map(({ entry: _entry, ...fact }) => fact);
    render(<JournalTabContent {...baseProps} journalFacts={facts} />);

    expect(placeLines()).toEqual(['Pine Barrens', JOURNAL_PLACES_WIRE.facts[1].content]);
  });
});

describe('JournalTabContent named people and places (#2079)', () => {
  const linesUnder = (heading: string): string[] =>
    within(screen.getByRole('heading', { name: heading }).parentElement!)
      .getAllByRole('listitem')
      .map((item) => item.textContent ?? '');

  it('lists each person and place once, under one name, from the route body', () => {
    render(
      <JournalTabContent
        {...baseProps}
        journalFacts={JOURNAL_PEOPLE_WIRE.facts}
        journalPlaces={JOURNAL_PEOPLE_WIRE.places}
        journalPeople={JOURNAL_PEOPLE_WIRE.people}
      />,
    );

    expect(linesUnder('People')).toEqual([
      'Breaks-Branches(1 more note)',
      'Ines Calado',
      'Little Fig(1 more note)',
    ]);
    // The known place the row calls a chamber is one entry under the map's name.
    expect(linesUnder('Places')).toEqual([
      'The Hanging Archive(1 more note)',
      'The Weeping Pool(1 more note)',
    ]);
  });

  it('shows People for a story that has named someone and stored no row', () => {
    render(<JournalTabContent {...baseProps} journalPeople={JOURNAL_PEOPLE_WIRE.people} />);

    expect(linesUnder('People')).toEqual(['Breaks-Branches', 'Ines Calado', 'Little Fig']);
  });
});

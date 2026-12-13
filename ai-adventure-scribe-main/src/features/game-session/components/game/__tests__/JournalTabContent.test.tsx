import { render, screen, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

import { JOURNAL_FACT_LINE_LIMIT } from '../../../../../../shared/journal-fact-group';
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
          fact('f4', 'location', 'A cracked blue tile by the east door.'),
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
});

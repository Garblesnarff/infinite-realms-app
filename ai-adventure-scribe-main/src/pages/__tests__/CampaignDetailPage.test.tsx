import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import CampaignDetailPage from '../CampaignDetailPage';
import StarterCharacterSelectionPage from '../StarterCharacterSelectionPage';

import type { StarterCampaign } from '@/hooks/use-starter-campaigns';
import type { StarterCharacterTemplate } from '@/hooks/use-starter-character-templates';
import type * as StarterCharacterSeeding from '@/services/character/starter-character-seeding';
import type { RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';

const state = vi.hoisted(() => ({
  campaign: null as StarterCampaign | null,
  user: null as { id: string } | null,
  userPlan: null as string | null,
  templates: [] as StarterCharacterTemplate[],
  templatesLoading: false,
  templatesError: null as Error | null,
  retry: vi.fn(),
  resolveOrCreate: vi.fn(),
  seed: vi.fn(),
  listCampaigns: vi.fn(),
  listSessions: vi.fn(),
  listCharacters: vi.fn(),
  fetchSessionCompletionState: vi.fn(),
  fetchSessionFallenState: vi.fn(),
  fetchWhenIdle: vi.fn(),
  loadGamePage: vi.fn(),
}));
vi.mock('@/routes/early-code', () => ({
  fetchWhenIdle: state.fetchWhenIdle,
  loadGamePage: state.loadGamePage,
}));

vi.mock('@/hooks/use-starter-campaigns', () => ({
  useStarterCampaign: () => ({ campaign: state.campaign, isLoading: false, error: null }),
}));
vi.mock('@/hooks/use-starter-character-templates', () => ({
  useStarterCharacterTemplates: () => ({
    templates: state.templates,
    isLoading: state.templatesLoading,
    error: state.templatesError,
    retry: state.retry,
  }),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: state.user, userPlan: state.userPlan }),
}));
// The card has its own reads and its own test: campaign-page-continue-2402.test.tsx.
vi.mock('@/features/campaign/components/list/ContinueStoryCard', () => ({
  ContinueStoryCard: () => null,
}));
vi.mock('@/services/starter-campaign-bootstrap', () => ({
  resolveOrCreateStarterCampaign: state.resolveOrCreate,
}));
vi.mock('@/services/character/starter-character-seeding', async (importOriginal) => {
  const actual = await importOriginal<typeof StarterCharacterSeeding>();
  return { ...actual, seedStarterCharacter: state.seed };
});
vi.mock('@/services/user-data-api', () => ({
  userDataApi: {
    listCampaigns: state.listCampaigns,
    listSessions: state.listSessions,
    listCharacters: state.listCharacters,
    fetchSessionCompletionState: state.fetchSessionCompletionState,
    fetchSessionFallenState: state.fetchSessionFallenState,
  },
}));

function campaign(overrides: Partial<StarterCampaign>): StarterCampaign {
  return {
    id: 'c1',
    slug: 'the-eternal-feast',
    title: 'The Eternal Feast',
    tagline: null,
    genre: [],
    tone: [],
    difficulty: 'medium',
    levelRange: null,
    estimatedSessions: null,
    premise: 'A banquet that never ends.',
    creativeBrief: null,
    overview: null,
    isComplete: true,
    isPublished: true,
    isFeatured: false,
    coverImageUrl: null,
    bannerImageUrl: null,
    ...overrides,
  };
}

function template(overrides: Partial<StarterCharacterTemplate> = {}): StarterCharacterTemplate {
  return {
    id: 't1',
    starterCampaignId: 'c1',
    templateKey: 'bram',
    name: 'Bram',
    tagline: 'A brave soul.',
    race: 'Human',
    subrace: null,
    class: 'Fighter',
    subclass: null,
    background: null,
    level: 1,
    abilityScores: {
      strength: 16,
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
    adaptedBackstory: null,
    campaignHook: null,
    portraitUrl: null,
    cardImageUrl: null,
    portraitPrompt: null,
    displayOrder: 0,
    ...overrides,
  };
}

const navTarget = vi.hoisted(() => ({ pathname: '', search: '', hash: '' }));

function LocationCapture({ label }: { label: string }): ReactElement {
  const location = useLocation();
  navTarget.pathname = location.pathname;
  navTarget.search = location.search;
  navTarget.hash = location.hash;
  return <div>{label}</div>;
}

/** #1122: the router state of the current entry, as back/forward/reload would find it. */
const routerState: { current: unknown } = { current: undefined };
function RouterStateProbe(): null {
  routerState.current = useLocation().state;
  return null;
}

/** #1122: let every pending promise (resolve -> seed -> navigate) settle before a "nothing started" check. */
async function flushPromises(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** #1122: the entry CallbackPage navigates to after sign-in (returnTo + authReturn state). */
const AUTH_RETURN_ENTRY = {
  pathname: '/explore/the-eternal-feast',
  hash: '#heroes',
  state: { authReturn: true },
};

function renderPage(
  entry: string | typeof AUTH_RETURN_ENTRY = '/explore/the-eternal-feast',
): RenderResult {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[entry]}>
        <RouterStateProbe />
        {/* #1122: an in-app link to the same campaign; same route, so no remount. */}
        <Link to="/explore/the-eternal-feast">same campaign link</Link>
        <Routes>
          <Route path="/explore/:slug" element={<CampaignDetailPage />} />
          <Route path="/app/game/:campaignId" element={<LocationCapture label="game page" />} />
          <Route path="/auth/callback" element={<div>callback page</div>} />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>,
  );
}

beforeEach(() => {
  document.body.classList.remove('ir-table-look');
  state.campaign = null;
  state.user = null;
  state.userPlan = null;
  state.templates = [];
  state.templatesLoading = false;
  state.templatesError = null;
  state.retry.mockClear();
  state.resolveOrCreate.mockReset();
  state.seed.mockReset();
  state.listCampaigns.mockReset();
  state.listCampaigns.mockResolvedValue([]);
  state.listSessions.mockReset();
  state.listSessions.mockResolvedValue([]);
  state.fetchSessionCompletionState.mockReset();
  state.fetchSessionCompletionState.mockResolvedValue(null);
  state.fetchSessionFallenState.mockReset();
  state.fetchSessionFallenState.mockResolvedValue(null);
  state.resolveOrCreate.mockResolvedValue('camp9');
  state.seed.mockResolvedValue({ id: 'char9' });
  window.sessionStorage.clear();
  navTarget.pathname = '';
  navTarget.search = '';
  navTarget.hash = '';
});

// #2393: the page says "Single session"; a Free player learns the size of a day before he starts.
describe('CampaignDetailPage: the size of Free', () => {
  it.each([
    ['a visitor', null, null, true],
    ['a Free player', { id: 'u1' }, 'free', true],
    ['a Legend', { id: 'u1' }, 'pro', false],
    ['a player whose plan is not known', { id: 'u1' }, null, false],
  ])('is told to the right reader: %s', (_name, user, plan, told) => {
    Object.assign(state, { user, userPlan: plan, campaign: campaign({}) });
    renderPage();
    const line = screen.queryByText(
      'Free: up to 15 story turns a day. You can go on tomorrow, right where you stopped.',
    );
    expect(Boolean(line)).toBe(told);
  });
});

describe('CampaignDetailPage "The story" Read more (#2281, #89, #1432 item 2)', () => {
  it('fills the details from the first overview section with prose', () => {
    state.campaign = campaign({
      overview:
        '# The Eternal Feast\n\n---\n\n## Campaign Overview\n\nThe guests have been eating for a century.',
    });
    renderPage();

    const details = screen.getByText('The story').closest('section');
    expect(details).toHaveTextContent('The guests have been eating for a century.');
  });

  it('shows the premise and no overview text when the overview has only a title', () => {
    state.campaign = campaign({ overview: '# The Eternal Feast\n\n## Campaign Overview\n' });
    renderPage();

    const details = screen.getByText('The story').closest('section');
    expect(details).toHaveTextContent('A banquet that never ends.');
    expect(details).not.toHaveTextContent('Campaign Overview');
  });

  it('shows the premise when there is no overview', () => {
    state.campaign = campaign({ overview: null });
    renderPage();

    expect(screen.getByText('The story').closest('section')).toHaveTextContent(
      'A banquet that never ends.',
    );
  });

  it('shows only the overview prose when the premise is empty', () => {
    state.campaign = campaign({ premise: '  ', overview: 'An opening line.' });
    renderPage();

    const details = screen.getByText('The story').closest('section');
    expect(details).toHaveTextContent('An opening line.');
    expect(details).not.toHaveTextContent('A banquet');
  });

  it('hides the story entirely when there is no story at all', () => {
    state.campaign = campaign({ premise: '  ', overview: null });
    renderPage();

    expect(screen.queryByText('The story')).not.toBeInTheDocument();
  });

  it('cuts the overview story at a sentence end, never mid-word', () => {
    state.campaign = campaign({
      premise: '  ',
      overview: `Sentence one. ${'word '.repeat(200)}`,
    });
    renderPage();

    const details = screen.getByText('The story').closest('section');
    expect(details).toHaveTextContent('Sentence one.');
    expect(details).not.toHaveTextContent('word');
    expect(details?.querySelector('[class*="line-clamp"]')).toBeNull();
  });

  it('cuts a preview that has no sentence at the last whole word', () => {
    const overview = `${'cavern '.repeat(160)}unfinishedword`;
    expect(overview.length).toBeGreaterThan(800);
    state.campaign = campaign({ premise: '  ', overview });
    renderPage();

    const details = screen.getByText('The story').closest('section');
    const story = details?.querySelector('p')?.textContent ?? '';
    expect(story).not.toMatch(/unfinished/);
    expect(story.endsWith('cavern…') || story.endsWith('cavern')).toBe(true);
    expect(details?.querySelector('[class*="line-clamp"]')).toBeNull();
  });

  it('keeps an authorial ellipsis tail instead of cutting at it', () => {
    state.campaign = campaign({ premise: '  ', overview: 'He paused... then left.' });
    renderPage();

    const details = screen.getByText('The story').closest('section');
    expect(details).toHaveTextContent('He paused... then left.');
  });

  it('shows no Read more when the premise is the whole story (#2083)', () => {
    state.campaign = campaign({
      overview: '# Lantern Deep\n\n## Campaign Overview\n\n**Difficulty:** Hard',
    });
    renderPage();

    expect(screen.getByText('The story')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Read more' })).not.toBeInTheDocument();
  });

  it('toggles Read more / Show less with aria-expanded, keeping the story in the document', () => {
    state.campaign = campaign({ overview: 'An opening line.' });
    renderPage();

    const toggle = screen.getByRole('button', { name: 'Read more' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('The story').closest('section')).toHaveTextContent('An opening line.');

    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText('The story').closest('section')).toHaveTextContent('An opening line.');

    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.getByRole('button', { name: 'Read more' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('reveals the uncapped narrative end after Read more when the first section exceeds 800 chars', () => {
    const finalSentence = 'The final gate bears a silver fox and opens into daylight.';
    const prose = `${'The expedition follows the ancient rope through the impossible cavern. '.repeat(20)}${finalSentence}`;
    expect(prose.length).toBeGreaterThan(800);
    state.campaign = campaign({
      premise: '  ',
      overview: `# Abyssal Descent\n\n## Campaign Overview\n\n${prose}`,
    });
    renderPage();

    const story = () => screen.getByText('The story').closest('section') as HTMLElement;
    expect(story()).not.toHaveTextContent(finalSentence);

    fireEvent.click(screen.getByRole('button', { name: 'Read more' }));

    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(story()).toHaveTextContent(finalSentence);

    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(story()).not.toHaveTextContent(finalSentence);
  });
});

describe('CampaignDetailPage level and length labels (#829)', () => {
  // Fixture follows the real producers: parseOverview stores levelRange
  // "3-3" (Start 3 → Finish 3) and, today, estimatedSessions "2-4" — the
  // hours range of the one-shot line — and mapCampaignRow carries the raw
  // overview onto the campaign object.
  it('shows Level 3 and "Single session (2–4 hours)" for a level-3 one-shot', () => {
    state.campaign = campaign({
      levelRange: '3-3',
      estimatedSessions: '2-4',
      overview: [
        '# Twelve Bells',
        '',
        '**Player Level Range:** Start **3** → Finish **3**',
        '',
        '**Estimated Length:** One-shot — 1 session (2–4 hours)',
        '',
        '## Campaign Overview',
        '',
        'The bell tolls for the village.',
      ].join('\n'),
    });
    renderPage();

    expect(screen.getByText('Level 3')).toBeInTheDocument();
    expect(screen.getByText('Single session (2–4 hours)')).toBeInTheDocument();
    expect(screen.queryByText('2-4 sessions')).not.toBeInTheDocument();
  });

  it('keeps the level-1 full campaign labels byte-identical', () => {
    state.campaign = campaign({
      levelRange: '1-5',
      estimatedSessions: '8-12',
      overview: [
        '# The Eternal Feast',
        '',
        '**Player Level Range:** Start **1** → Finish **5**',
        '',
        '**Estimated Length:** 8-12 sessions',
        '',
        '## Campaign Overview',
        '',
        'The guests have been eating for a century.',
      ].join('\n'),
    });
    renderPage();

    expect(screen.getByText('Level 1-5')).toBeInTheDocument();
    expect(screen.getByText('8-12 sessions')).toBeInTheDocument();
  });
});

describe('CampaignDetailPage one title, one difficulty, one level range (#2083)', () => {
  // The overview is the bible as the ingest stores it: title, an italic byline that says
  // "Very Hard difficulty", then the first section. The fields are what the ingest read from it:
  // parseDifficulty stores "Very Hard" as `hard`, and levelRange comes from Start / Finish.
  const abyssal = [
    '# Abyssal Descent',
    '',
    '*A Horror / Survival campaign — Short Campaign (10–15 sessions) — Very Hard difficulty*',
    '',
    '---',
    '',
    '## Campaign Overview',
    '',
    'The expedition went down and the rope gave way.',
  ].join('\n');

  it('shows the title once and the difficulty once, from the fields', () => {
    state.campaign = campaign({
      title: 'Abyssal Descent',
      premise: 'The only way out is through.',
      difficulty: 'hard',
      levelRange: '7-10',
      overview: abyssal,
    });
    const { container } = renderPage();

    expect(screen.getAllByRole('heading', { name: 'Abyssal Descent' })).toHaveLength(1);
    expect(container.textContent?.match(/Abyssal Descent/g)).toHaveLength(1);
    expect(screen.getByText('Hard')).toBeInTheDocument();
    expect(container.textContent).not.toContain('Very Hard');
    expect(screen.getByText('Level 7-10')).toBeInTheDocument();
    expect(screen.getByText('The story').closest('section')).toHaveTextContent(
      'The expedition went down and the rope gave way.',
    );
  });

  it('shows the Core Premise as the story when the premise field is empty, and not twice when it is set', () => {
    const overview = [
      '# The Sunken Meridian',
      '',
      '**Difficulty:** Hard',
      '',
      '**Core Premise:** A drowned meridian line of ley power has resurfaced.',
      '',
      '## The Story',
      '',
      'The campaign opens in a harbour tavern.',
    ].join('\n');

    state.campaign = campaign({ title: 'The Sunken Meridian', premise: '  ', overview });
    const empty = renderPage();
    expect(screen.getByText('The story').closest('section')).toHaveTextContent(
      'A drowned meridian line of ley power has resurfaced.',
    );
    empty.unmount();

    state.campaign = campaign({
      title: 'The Sunken Meridian',
      premise: 'A drowned meridian line of ley power has resurfaced.',
      overview,
    });
    const { container } = renderPage();
    expect(container.textContent?.match(/A drowned meridian line/g)).toHaveLength(1);
  });

  it('prints no level text from the bible header beside the level chip', () => {
    state.campaign = campaign({
      title: 'The Sunken Meridian',
      premise: 'A drowned meridian line of ley power has resurfaced.',
      difficulty: 'hard',
      levelRange: '1-8',
      overview: [
        '# The Sunken Meridian',
        '',
        '**Difficulty:** Hard',
        '**Player Level Range:** Start **1** → Finish **8**',
        '**Estimated Length:** 8-12 sessions',
        '',
        '**Core Premise:** A drowned meridian line of ley power has resurfaced.',
        '',
        '## The Story',
        '',
        'The campaign opens in a harbour tavern.',
      ].join('\n'),
    });
    const { container } = renderPage();

    expect(screen.getByText('Level 1-8')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/Start 1|Finish 8|Player Level Range/);
    expect(container.textContent?.match(/A drowned meridian line/g)).toHaveLength(1);
  });
});

describe('CampaignDetailPage premise taken from the overview (#2083)', () => {
  // The Eternal Feast has no Core Premise line, so the ingest's premise is its first paragraph.
  const FIRST = 'The Eternal Feast is a legendary restaurant. The party are the new staff.';
  const overview = `# The Eternal Feast\n## "A Restaurant"\n\n### Campaign Overview\n\n${FIRST}\n\nThe old owner vanished.`;

  it.each([
    ['the whole first paragraph', FIRST],
    ['a premise the ingest cut at a sentence', 'The Eternal Feast is a legendary restaurant.'],
    ['a premise the ingest cut at a word', 'The Eternal Feast is a legendary…'],
    ['a premise with a space before the dots', 'The Eternal Feast is a legendary ...'],
  ])('shows the story one time when the premise is %s', (_name, premise) => {
    state.campaign = campaign({ premise, overview });
    const { container } = renderPage();
    expect(container.textContent?.split('The Eternal Feast is a legendary')).toHaveLength(2);
    expect(container.textContent).toContain('The old owner vanished.');
  });
});

describe('CampaignDetailPage difficulty chip and hard-campaign note (#1432 item 2)', () => {
  // Fixtures follow the real producer: mapCampaignRow in
  // use-starter-campaigns maps `difficulty` straight off the DB row, so the
  // fixtures below are the mapped shape, not an invented one.
  it('shows the difficulty capitalized from campaign.difficulty', () => {
    state.campaign = campaign({ difficulty: 'hard', levelRange: '3-3', tone: [] });
    renderPage();

    expect(screen.getByText('Hard')).toBeInTheDocument();
    expect(screen.getByText('Level 3')).toBeInTheDocument();
  });

  it('capitalizes hyphenated difficulties like the card formatter', () => {
    state.campaign = campaign({ difficulty: 'medium-hard', tone: [] });
    renderPage();

    expect(screen.getByText('Medium Hard')).toBeInTheDocument();
  });

  it('shows the hard note for difficulty hard, case-insensitive, with the board copy', () => {
    for (const difficulty of ['hard', 'Hard', 'HARD']) {
      state.campaign = campaign({ difficulty });
      const { unmount } = renderPage();
      expect(
        screen.getByText(
          'Hard difficulty: difficulty targets (DC) and enemy defense numbers (AC) start hidden. You can show them in Settings → Table.',
        ),
      ).toBeInTheDocument();
      unmount();
    }
  });

  it('hides the hard note when the difficulty is not hard', () => {
    state.campaign = campaign({ difficulty: 'medium' });
    renderPage();

    expect(
      screen.queryByText(
        'Hard difficulty: difficulty targets (DC) and enemy defense numbers (AC) start hidden. You can show them in Settings → Table.',
      ),
    ).not.toBeInTheDocument();
  });

  it('omits the difficulty segment and fabricates no level when fields are missing', () => {
    state.campaign = campaign({ difficulty: ' ', levelRange: null, tone: [] });
    renderPage();

    expect(screen.queryByText(/^Level/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Level 1(?!-)/)).not.toBeInTheDocument();
  });
});

describe('CampaignDetailPage banner (PublicCampaign board)', () => {
  it('shows genre, difficulty, level and length as chips over the banner art', () => {
    state.campaign = campaign({
      genre: ['Horror', 'Survival'],
      difficulty: 'hard',
      levelRange: '1-1',
      estimatedSessions: '10-15',
      tone: ['terrifying', 'claustrophobic', 'sanity-breaking'],
      bannerImageUrl: 'https://example.test/abyss.jpg',
    });
    renderPage();

    const banner = screen.getByTestId('campaign-banner');
    const chips = within(within(banner).getByRole('list', { name: 'About this campaign' }))
      .getAllByRole('listitem')
      .map((chip) => [chip.textContent, chip.style.color]);
    expect(chips).toEqual([
      ['Horror', 'rgb(234, 238, 250)'],
      ['Survival', 'rgb(234, 238, 250)'],
      ['Hard', 'rgb(239, 138, 138)'],
      ['Level 1', 'rgb(243, 222, 176)'],
      ['10-15 sessions', 'rgb(243, 222, 176)'],
    ]);
    expect(within(banner).getByRole('heading', { level: 1 })).toHaveTextContent(
      'The Eternal Feast',
    );
    expect(
      within(banner).getByText('Terrifying · Claustrophobic · Sanity-breaking'),
    ).toBeInTheDocument();
    expect(within(banner).getByRole('img', { name: 'The Eternal Feast artwork' })).toHaveAttribute(
      'src',
      'https://example.test/abyss.jpg',
    );
  });

  it('draws a gold difficulty chip for a campaign that is not Hard, and no chip list when there is nothing to show', () => {
    state.campaign = campaign({ difficulty: 'medium' });
    const { unmount } = renderPage();
    expect(screen.getByText('Medium').style.color).toBe('rgb(243, 222, 176)');
    unmount();

    state.campaign = campaign({ difficulty: ' ' });
    renderPage();
    expect(screen.queryByRole('list', { name: 'About this campaign' })).toBeNull();
  });

  it('writes the text a player must read at 14 px on a phone (#2137)', () => {
    state.campaign = campaign({ difficulty: 'hard' });
    state.templates = [template()];
    renderPage();

    const read = [
      within(screen.getByRole('list', { name: 'About this campaign' })).getByText('Hard'),
      screen.getByText(/1 Campaign ›/),
      screen.getByText(/You can view your hero’s full stats/),
      screen.getByText(/· Level \d+$/),
    ];
    for (const line of read) expect(line).toHaveClass('max-[700px]:text-sm');
  });

  it('ends on the board footer line with the year', () => {
    state.campaign = campaign({});
    renderPage();

    expect(screen.getByRole('contentinfo')).toHaveTextContent(
      `© ${new Date().getFullYear()} Infinite Realms. All rights reserved.`,
    );
  });
});

describe('CampaignDetailPage heroes (#89)', () => {
  it('starts the chosen Table hero through the existing play flow', async () => {
    document.body.classList.add('ir-table-look');
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Play as Bram' }));
    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(state.seed).toHaveBeenCalledTimes(1);
    document.body.classList.remove('ir-table-look');
  });

  it('the play button reads "Play as {typed name}" once a typed name is accepted (#1856)', () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    renderPage();
    expect(screen.getByRole('button', { name: 'Play as Bram' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Name your hero'), { target: { value: 'Mara' } });
    expect(screen.getByRole('button', { name: 'Play as Mara' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Play as Bram' })).not.toBeInTheDocument();
  });

  it('signed out, the button reads "Sign in to play as {typed name}" once a name is accepted (#1856)', () => {
    state.campaign = campaign({});
    state.user = null;
    state.templates = [template()];
    renderPage();
    fireEvent.change(screen.getByLabelText('Name your hero'), { target: { value: 'Mara' } });
    expect(screen.getByRole('button', { name: 'Sign in to play as Mara' })).toBeInTheDocument();
    expect(screen.queryByText('Sign in to play as Bram')).not.toBeInTheDocument();
  });

  it('an invalid typed name keeps the printed name on the play button (#1856)', () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    renderPage();
    fireEvent.change(screen.getByLabelText('Name your hero'), { target: { value: 'Mara3' } });
    const button = screen.getByRole('button', { name: 'Play as Bram' });
    expect(button).toBeInTheDocument();
    expect(button).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Play as Mara3' })).not.toBeInTheDocument();
  });

  it('seeds the typed hero name on the copy, and leaves the template title alone (#1741)', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    renderPage();
    fireEvent.change(screen.getByLabelText('Name your hero'), { target: { value: 'Mara' } });
    fireEvent.click(screen.getByRole('button', { name: 'Play as Mara' }));
    expect(screen.getByText(/Setting up .* for Mara…/)).toBeInTheDocument();
    await waitFor(() => expect(state.seed).toHaveBeenCalledTimes(1));
    expect(state.seed.mock.calls[0][0]).toMatchObject({ id: 't1', name: 'Mara' });
    expect(state.templates[0].name).toBe('Bram');
  });

  it('offers only the campaign premade, not a hero from another campaign (#1740)', () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.listCharacters.mockClear();
    state.listCharacters.mockResolvedValue([
      { id: 'other-1', name: 'Mira', race: 'Elf', class: 'Ranger', level: 3 },
    ]);
    renderPage();

    expect(screen.getByRole('button', { name: 'Play as Bram' })).toBeInTheDocument();
    expect(screen.queryByText('Mira')).not.toBeInTheDocument();
    expect(screen.queryByText('Your characters')).not.toBeInTheDocument();
    // /explore never requests the account's own characters.
    expect(state.listCharacters).not.toHaveBeenCalled();
  });

  it('shows the header, step hint, and back link', () => {
    state.campaign = campaign({
      tagline: 'A feast that never ends.',
      tone: ['dark', 'mystery'],
      levelRange: '1-5',
      estimatedSessions: '8-12',
    });
    renderPage();

    expect(screen.getByRole('heading', { name: 'The Eternal Feast' })).toBeInTheDocument();
    expect(screen.getByText('A feast that never ends.')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('campaign-banner')).getByRole('link', { name: 'All campaigns' }),
    ).toHaveAttribute('href', '/explore');
    expect(screen.getByText('2 Hero')).toBeInTheDocument();
    // PublicCampaign board: tone is the line under the title, not a meta segment.
    expect(screen.getByText('Dark · Mystery')).toBeInTheDocument();
  });

  it('renders the hero card with server-rule HP/AC for a level-1 fighter', () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    renderPage();

    // Fighter d10 + CON 14 (+2) = 12 HP; no armour + DEX 12 (+1) = 11 AC.
    // These are the shared server-rule values, not hand-written constants
    // in the component: the card calls the same helpers the server does.
    const card = screen.getByText('Play as Bram').closest('article');
    expect(card).toHaveTextContent('Human Fighter · Level 1');
    expect(card).toHaveTextContent('A brave soul.');
    expect(card).toHaveTextContent('Health (HP) 12 · Armor Class (AC) 11');
  });

  it('starts the game in one click: resolve, seed, navigate', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    renderPage();

    fireEvent.click(screen.getByText('Play as Bram'));

    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(state.resolveOrCreate).toHaveBeenCalledTimes(1);
    expect(state.seed).toHaveBeenCalledTimes(1);
    expect(state.seed.mock.calls[0][0]).toMatchObject({ id: 't1', name: 'Bram' });
    // The navigate target is the retired page's exact target, query included.
    expect(navTarget.pathname).toBe('/app/game/camp9');
    expect(navTarget.search).toContain('character=char9');
    expect(navTarget.search).toContain('starterCampaign=c1');
    expect(navTarget.search).toContain('new=true');
  });

  it('plays in the campaign the death screen names, without resolving it by title', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    renderPage('/explore/the-eternal-feast?campaignId=camp-7#heroes');
    fireEvent.click(screen.getByText('Play as Bram'));
    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(state.resolveOrCreate).not.toHaveBeenCalled();
    expect(state.seed.mock.calls[0][1]).toBe('camp-7');
    expect(navTarget.pathname).toBe('/app/game/camp-7');
  });

  it('continues the saved hero and offers a separate fresh playthrough', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.listSessions.mockResolvedValue([
      {
        starter_campaign_id: 'c1',
        character_id: 'old-hero',
        character: { name: 'Bram' },
        status: 'completed',
      },
    ]);
    state.listCampaigns.mockResolvedValue([{ name: state.campaign.title, id: 'camp9' }]);
    renderPage();
    expect(
      await screen.findByRole('button', { name: 'Start over from the beginning' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText('Play as Bram'));
    // #2118: a living game is asked about before it opens.
    fireEvent.click(await screen.findByRole('button', { name: 'Continue your game' }));
    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(state.seed).not.toHaveBeenCalled();
    expect(navTarget.search).toContain('character=old-hero');
    expect(navTarget.search).not.toContain('new=true');
  });

  it('#2015: a hero who finished the one-shot starts a new playthrough from the template', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.listCampaigns.mockResolvedValue([{ name: state.campaign.title, id: 'camp9' }]);
    state.listSessions.mockResolvedValue([
      {
        id: 'finished-session',
        starter_campaign_id: 'c1',
        character_id: 'old-hero',
        character: { name: 'Bram', starter_template_id: 't1' },
        status: 'completed',
        session_number: 1,
        summary: 'The feast ends; the guests go home.',
      },
    ]);
    state.fetchSessionCompletionState.mockImplementation(async (id: string) =>
      id === 'finished-session' ? { summary: 'The feast ends; the guests go home.' } : null,
    );
    renderPage();
    await screen.findByRole('button', { name: 'Start over from the beginning' });
    fireEvent.click(screen.getByText('Play as Bram'));
    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(state.fetchSessionCompletionState).toHaveBeenCalledWith('finished-session');
    expect(state.seed).toHaveBeenCalledTimes(1);
    expect(state.seed.mock.calls[0][0]).toMatchObject({ id: 't1', name: 'Bram' });
    expect(navTarget.search).toContain('character=char9');
    expect(navTarget.search).toContain('new=true');
  });

  it('#2015: a hand-ended save of the same hero still continues (not a finished one-shot)', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.listCampaigns.mockResolvedValue([{ name: state.campaign.title, id: 'camp9' }]);
    state.listSessions.mockResolvedValue([
      {
        id: 'ended-session',
        starter_campaign_id: 'c1',
        character_id: 'old-hero',
        character: { name: 'Bram', starter_template_id: 't1' },
        status: 'completed',
        session_number: 1,
        summary: null,
      },
    ]);
    state.fetchSessionCompletionState.mockResolvedValue(null);
    renderPage();
    await screen.findByRole('button', { name: 'Start over from the beginning' });
    fireEvent.click(screen.getByText('Play as Bram'));
    // #2118: a living game is asked about before it opens.
    fireEvent.click(await screen.findByRole('button', { name: 'Continue your game' }));
    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(state.fetchSessionCompletionState).toHaveBeenCalledWith('ended-session');
    expect(state.seed).not.toHaveBeenCalled();
    expect(navTarget.search).toContain('character=old-hero');
    expect(navTarget.search).not.toContain('new=true');
  });

  it('#2015: with two saved copies, the finished one is dropped and the other continues without a picker', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.listSessions.mockResolvedValue([
      {
        id: 'finished-session',
        starter_campaign_id: 'c1',
        character_id: 'hero-done',
        character: { name: 'Bram' },
        status: 'completed',
        session_number: 1,
      },
      {
        id: 'open-session',
        starter_campaign_id: 'c1',
        character_id: 'hero-open',
        character: { name: 'Bram' },
        status: 'completed',
        session_number: 2,
      },
    ]);
    state.fetchSessionCompletionState.mockImplementation(async (id: string) =>
      id === 'finished-session' ? { summary: 'Done.' } : null,
    );
    renderPage();
    fireEvent.click(screen.getByText('Play as Bram'));
    // #2118: a living game is asked about before it opens.
    fireEvent.click(await screen.findByRole('button', { name: 'Continue your game' }));
    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(state.seed).not.toHaveBeenCalled();
    expect(navTarget.search).toContain('character=hero-open');
  });

  it('#2015: with three saved copies, the picker never offers the finished one', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.listSessions.mockResolvedValue(
      ['hero-done', 'hero-a', 'hero-b'].map((characterId, index) => ({
        id: `${characterId}-s1`,
        starter_campaign_id: 'c1',
        character_id: characterId,
        character: { name: 'Bram' },
        status: 'completed',
        session_number: index + 1,
      })),
    );
    state.fetchSessionCompletionState.mockImplementation(async (id: string) =>
      id === 'hero-done-s1' ? { summary: 'Done.' } : null,
    );
    renderPage();
    fireEvent.click(screen.getByText('Play as Bram'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole('button', { name: /Session \d/ })).toHaveLength(2);
    expect(within(dialog).queryByRole('button', { name: /Session 1/ })).not.toBeInTheDocument();
    expect(state.seed).not.toHaveBeenCalled();
  });

  it('#2015: a failed completion check seeds nothing and navigates nowhere (fail closed)', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.listSessions.mockResolvedValue([
      {
        id: 'finished-session',
        starter_campaign_id: 'c1',
        character_id: 'old-hero',
        character: { name: 'Bram' },
        status: 'completed',
        session_number: 1,
      },
    ]);
    state.fetchSessionCompletionState.mockRejectedValue(new Error('context down'));
    renderPage();
    fireEvent.click(screen.getByText('Play as Bram'));
    await waitFor(() => expect(state.fetchSessionCompletionState).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText('Play as Bram').closest('button')).not.toBeDisabled(),
    );
    expect(state.seed).not.toHaveBeenCalled();
    expect(screen.queryByText('game page')).not.toBeInTheDocument();
  });

  it('#2080: a fallen hero is not resumed; the start seeds a new hero and the dead game stays as it was', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.listCampaigns.mockResolvedValue([{ name: state.campaign.title, id: 'camp9' }]);
    state.listSessions.mockResolvedValue([
      {
        id: 'fallen-session',
        starter_campaign_id: 'c1',
        character_id: 'fallen-hero',
        character: { name: 'Bram', starter_template_id: 't1' },
        status: 'active',
        session_number: 2,
      },
    ]);
    state.fetchSessionFallenState.mockImplementation(async (id: string) =>
      id === 'fallen-session' ? { characterId: 'fallen-hero', diedAt: null } : null,
    );
    renderPage();
    fireEvent.click(screen.getByText('Play as Bram'));
    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(state.fetchSessionFallenState).toHaveBeenCalledWith('fallen-session');
    expect(state.seed).toHaveBeenCalledTimes(1);
    expect(navTarget.search).toContain('character=char9');
    expect(navTarget.search).not.toContain('fallen-hero');
    expect(navTarget.search).toContain('new=true');
  });

  it('#2080: with a fallen copy and a living copy, the living one continues without a picker', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.listSessions.mockResolvedValue(
      ['fallen-hero', 'living-hero'].map((characterId, index) => ({
        id: `${characterId}-s1`,
        starter_campaign_id: 'c1',
        character_id: characterId,
        character: { name: 'Bram' },
        status: 'active',
        session_number: index + 1,
      })),
    );
    state.fetchSessionFallenState.mockImplementation(async (id: string) =>
      id === 'fallen-hero-s1' ? { characterId: 'fallen-hero', diedAt: null } : null,
    );
    renderPage();
    fireEvent.click(screen.getByText('Play as Bram'));
    // #2118: a living game is asked about before it opens.
    fireEvent.click(await screen.findByRole('button', { name: 'Continue your game' }));
    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(state.seed).not.toHaveBeenCalled();
    expect(navTarget.search).toContain('character=living-hero');
  });

  it('#2080: with two fallen copies and one living, the picker never offers a fallen one', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.listSessions.mockResolvedValue(
      ['fallen-a', 'fallen-b', 'living-a', 'living-b'].map((characterId, index) => ({
        id: `${characterId}-s1`,
        starter_campaign_id: 'c1',
        character_id: characterId,
        character: { name: 'Bram' },
        status: 'active',
        session_number: index + 1,
      })),
    );
    state.fetchSessionFallenState.mockImplementation(async (id: string) =>
      id.startsWith('fallen') ? { characterId: id, diedAt: null } : null,
    );
    renderPage();
    fireEvent.click(screen.getByText('Play as Bram'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole('button', { name: /Session \d/ })).toHaveLength(2);
    expect(
      within(dialog).queryByRole('button', { name: /Session [12] ·/ }),
    ).not.toBeInTheDocument();
    expect(state.seed).not.toHaveBeenCalled();
  });

  it('#2080: a failed fallen check seeds nothing and navigates nowhere (fail closed)', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.listSessions.mockResolvedValue([
      {
        id: 'some-session',
        starter_campaign_id: 'c1',
        character_id: 'old-hero',
        character: { name: 'Bram' },
        status: 'active',
        session_number: 1,
      },
    ]);
    state.fetchSessionFallenState.mockRejectedValue(new Error('context down'));
    renderPage();
    fireEvent.click(screen.getByText('Play as Bram'));
    await waitFor(() => expect(state.fetchSessionFallenState).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText('Play as Bram').closest('button')).not.toBeDisabled(),
    );
    expect(state.seed).not.toHaveBeenCalled();
    expect(screen.queryByText('game page')).not.toBeInTheDocument();
  });

  it('asks which saved playthrough when the same hero name has multiple copies', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.listSessions.mockResolvedValue([
      {
        starter_campaign_id: 'c1',
        character_id: 'hero-a',
        character: { name: 'Bram' },
        status: 'completed',
        session_number: 3,
      },
      {
        starter_campaign_id: 'c1',
        character_id: 'hero-b',
        character: { name: 'Bram' },
        status: 'completed',
        session_number: 1,
      },
    ]);
    renderPage();
    fireEvent.click(screen.getByText('Play as Bram'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(state.seed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Session 1/ }));
    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(navTarget.search).toContain('character=hero-b');
  });

  it('hides the start-over button for a new player', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    renderPage();
    await waitFor(() => expect(state.listCampaigns).toHaveBeenCalledTimes(1));
    expect(
      screen.queryByRole('button', { name: 'Start over from the beginning' }),
    ).not.toBeInTheDocument();
    expect(state.resolveOrCreate).not.toHaveBeenCalled();
    expect(state.listSessions).not.toHaveBeenCalled();
  });

  it('starts a fresh playthrough only on the explicit choice', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.listCampaigns.mockResolvedValue([{ name: state.campaign.title, id: 'camp9' }]);
    state.listSessions.mockResolvedValue([
      {
        starter_campaign_id: 'c1',
        character_id: 'old-hero',
        character: { name: 'Mara', starter_template_id: 't1' },
        status: 'completed',
      },
    ]);
    renderPage();
    const startOver = await screen.findByRole('button', { name: 'Start over from the beginning' });
    expect(state.listSessions).toHaveBeenCalledTimes(1);
    fireEvent.click(startOver);
    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(state.listSessions).toHaveBeenCalledTimes(1);
    expect(state.seed).toHaveBeenCalledTimes(1);
    expect(state.seed).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't1' }),
      'camp9',
      expect.any(Function),
    );
    const params = new URLSearchParams(navTarget.search);
    expect(params.get('character')).toBe('char9');
    expect(params.get('character')).not.toBe('old-hero');
    expect(params.get('new')).toBe('true');
  });

  it('says "1 session" for a single estimated session', () => {
    state.campaign = campaign({ levelRange: '1', estimatedSessions: '1', overview: null });
    state.templates = [];
    renderPage();

    expect(screen.getByText('1 session')).toBeInTheDocument();
    expect(screen.queryByText('1 sessions')).not.toBeInTheDocument();
  });

  it('omits the level segment when the campaign declares no range', () => {
    state.campaign = campaign({ levelRange: null, estimatedSessions: '8-12', tone: [] });
    state.templates = [];
    renderPage();

    expect(screen.getByText('8-12 sessions')).toBeInTheDocument();
    expect(screen.queryByText(/Level/)).not.toBeInTheDocument();
  });

  it('renders a card without vitals instead of crashing on an unresolvable class', () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template({ class: 'NotAClass' })];
    renderPage();

    const card = screen.getByText('Play as Bram').closest('article');
    expect(card).toBeInTheDocument();
    expect(card).toHaveTextContent('Human NotAClass · Level 1');
    expect(card).not.toHaveTextContent('HP');
  });

  it('double-clicking seeds exactly one character', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    renderPage();

    const button = screen.getByText('Play as Bram');
    fireEvent.click(button);
    fireEvent.click(button);

    // The second click returns early on the synchronous in-flight guard;
    // the first click's seed runs after the awaited resolve step.
    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(state.seed).toHaveBeenCalledTimes(1);
  });

  it('shows the starting overlay and disables the other buttons', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template(), template({ id: 't2', name: 'Mira' })];
    let release!: (value: { id: string }) => void;
    state.seed.mockImplementation(() => new Promise((resolve) => void (release = resolve)));
    renderPage();

    fireEvent.click(screen.getByText('Play as Bram'));

    expect(await screen.findByText('Starting your adventure')).toBeInTheDocument();
    expect(screen.getByText('Setting up The Eternal Feast for Bram…')).toBeInTheDocument();
    expect(screen.getByText('Play as Mira')).toBeDisabled();
    // #2136: solid, so the hero cards do not show through the words.
    const overlay = screen.getByText('Starting your adventure').closest('[role="status"]');
    expect(overlay).toHaveClass('fixed', 'inset-0', 'bg-[rgb(4,7,13)]');
    release({ id: 'char9' });
    expect(await screen.findByText('game page')).toBeInTheDocument();
  });

  it('reads "Sign in to play as …" and routes to sign-in when signed out', async () => {
    state.campaign = campaign({});
    state.user = null;
    state.templates = [template()];
    renderPage();

    const originalLocation = window.location;
    delete (window as unknown as { location?: Location }).location;
    try {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: { ...originalLocation, href: '' },
      });

      fireEvent.click(screen.getByText('Sign in to play as Bram'));

      expect(window.location.href).toBe(
        '/v1/auth/login?returnTo=%2Fexplore%2Fthe-eternal-feast%23heroes',
      );
      expect(state.seed).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    }
  });

  it('auto-starts the pending hero when returning from sign-in', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    window.sessionStorage.setItem(
      'ir-pending-starter-hero',
      JSON.stringify({ slug: 'the-eternal-feast', templateId: 't1', at: Date.now() }),
    );
    renderPage(AUTH_RETURN_ENTRY);

    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(window.sessionStorage.getItem('ir-pending-starter-hero')).toBeNull();
  });

  it('does not start a fresh pending hero on a plain visit, and drops it (#1122)', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    window.sessionStorage.setItem(
      'ir-pending-starter-hero',
      JSON.stringify({ slug: 'the-eternal-feast', templateId: 't1', at: Date.now() }),
    );
    renderPage();

    expect(await screen.findByText('Play as Bram')).toBeInTheDocument();
    await flushPromises();
    expect(state.seed).not.toHaveBeenCalled();
    expect(screen.queryByText('game page')).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem('ir-pending-starter-hero')).toBeNull();
  });

  it('a plain visit after a dropped entry cannot be resumed by a later return (#1122)', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    window.sessionStorage.setItem(
      'ir-pending-starter-hero',
      JSON.stringify({ slug: 'the-eternal-feast', templateId: 't1', at: Date.now() }),
    );
    const first = renderPage();
    await screen.findByText('Play as Bram');
    first.unmount();

    renderPage(AUTH_RETURN_ENTRY);
    expect(await screen.findByText('Play as Bram')).toBeInTheDocument();
    await flushPromises();
    expect(state.seed).not.toHaveBeenCalled();
  });

  it('the return is consumed per navigation: a later same-slug link with a re-armed entry starts nothing (#1122)', async () => {
    // The return visit keeps the entry while the heroes fetch fails (a retry
    // may still resume it) -- the case the strategist's FIX names.
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templatesError = new Error('boom');
    window.sessionStorage.setItem(
      'ir-pending-starter-hero',
      JSON.stringify({ slug: 'the-eternal-feast', templateId: 't1', at: Date.now() }),
    );
    renderPage(AUTH_RETURN_ENTRY);
    expect(await screen.findByText('We could not load the heroes.')).toBeInTheDocument();
    // The marker is cleared from history at once: back/forward/reload of this
    // entry cannot re-arm it.
    expect(routerState.current).toBeNull();
    expect(window.sessionStorage.getItem('ir-pending-starter-hero')).not.toBeNull();

    // The heroes now load, and the player follows an in-app link to the same
    // campaign (same route: the page stays mounted).
    state.templatesError = null;
    state.templates = [template()];
    window.sessionStorage.setItem(
      'ir-pending-starter-hero',
      JSON.stringify({ slug: 'the-eternal-feast', templateId: 't1', at: Date.now() }),
    );
    fireEvent.click(screen.getByText('same campaign link'));

    expect(await screen.findByText('Play as Bram')).toBeInTheDocument();
    await flushPromises();
    expect(state.seed).not.toHaveBeenCalled();
    expect(screen.queryByText('game page')).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem('ir-pending-starter-hero')).toBeNull();
  });

  it('the return visit resumes once and clears the marker from history (#1122)', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    window.sessionStorage.setItem(
      'ir-pending-starter-hero',
      JSON.stringify({ slug: 'the-eternal-feast', templateId: 't1', at: Date.now() }),
    );
    renderPage(AUTH_RETURN_ENTRY);

    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(state.seed).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem('ir-pending-starter-hero')).toBeNull();
  });

  it('keeps the pending hero when templates fail, so a retry can resume it', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templatesError = new Error('boom');
    window.sessionStorage.setItem(
      'ir-pending-starter-hero',
      JSON.stringify({ slug: 'the-eternal-feast', templateId: 't1', at: Date.now() }),
    );
    renderPage(AUTH_RETURN_ENTRY);
    await flushPromises();

    expect(screen.getByText('We could not load the heroes.')).toBeInTheDocument();
    expect(state.seed).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem('ir-pending-starter-hero')).not.toBeNull();
  });

  it('drops the pending hero when templates load cleanly without it', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [];
    window.sessionStorage.setItem(
      'ir-pending-starter-hero',
      JSON.stringify({ slug: 'the-eternal-feast', templateId: 't1', at: Date.now() }),
    );
    renderPage(AUTH_RETURN_ENTRY);
    await flushPromises();

    expect(screen.getByText('Heroes for this campaign are not ready yet.')).toBeInTheDocument();
    expect(state.seed).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem('ir-pending-starter-hero')).toBeNull();
  });

  it('starts the chosen hero after a sign-up that took 29 minutes (#2320)', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    window.sessionStorage.setItem(
      'ir-pending-starter-hero',
      JSON.stringify({
        slug: 'the-eternal-feast',
        templateId: 't1',
        at: Date.now() - 29 * 60 * 1000,
      }),
    );
    renderPage(AUTH_RETURN_ENTRY);

    expect(await screen.findByText('game page')).toBeInTheDocument();
    expect(state.seed).toHaveBeenCalledTimes(1);
  });

  it('does not start from a stale pending hero, and removes it', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    window.sessionStorage.setItem(
      'ir-pending-starter-hero',
      JSON.stringify({
        slug: 'the-eternal-feast',
        templateId: 't1',
        at: Date.now() - 31 * 60 * 1000,
      }),
    );
    renderPage(AUTH_RETURN_ENTRY);
    await flushPromises();

    expect(screen.getByText('Play as Bram')).toBeInTheDocument();
    expect(state.seed).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem('ir-pending-starter-hero')).toBeNull();
  });

  it('treats a pending hero without a timestamp as stale', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    window.sessionStorage.setItem(
      'ir-pending-starter-hero',
      JSON.stringify({ slug: 'the-eternal-feast', templateId: 't1' }),
    );
    renderPage(AUTH_RETURN_ENTRY);
    await flushPromises();

    expect(screen.getByText('Play as Bram')).toBeInTheDocument();
    expect(state.seed).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem('ir-pending-starter-hero')).toBeNull();
  });

  it('clears the session-expired banner and refetches when the user signs in', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.seed.mockRejectedValue(Object.assign(new Error('unauthorized'), { status: 401 }));
    const { rerender } = renderPage();

    fireEvent.click(screen.getByText('Play as Bram'));
    expect(await screen.findByText('Your sign-in has expired.')).toBeInTheDocument();

    // Signed out elsewhere, then signed back in: the banner clears and the
    // heroes refetch instead of staring at the expired message. (Storage is
    // cleared here to isolate the banner clearing from the pending-hero
    // auto-start, which is covered by its own tests.)
    window.sessionStorage.clear();
    state.user = null;
    rerender(
      <HelmetProvider>
        <MemoryRouter initialEntries={['/explore/the-eternal-feast']}>
          <Routes>
            <Route path="/explore/:slug" element={<CampaignDetailPage />} />
            <Route path="/app/game/:campaignId" element={<LocationCapture label="game page" />} />
            <Route path="/auth/callback" element={<div>callback page</div>} />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>,
    );
    state.user = { id: 'u1' };
    rerender(
      <HelmetProvider>
        <MemoryRouter initialEntries={['/explore/the-eternal-feast']}>
          <Routes>
            <Route path="/explore/:slug" element={<CampaignDetailPage />} />
            <Route path="/app/game/:campaignId" element={<LocationCapture label="game page" />} />
            <Route path="/auth/callback" element={<div>callback page</div>} />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>,
    );

    expect(state.retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Your sign-in has expired.')).not.toBeInTheDocument();
    expect(screen.getByText('Play as Bram')).toBeInTheDocument();
  });

  it('retires /choose-character to the campaign page heroes section', async () => {
    render(
      <MemoryRouter initialEntries={['/explore/abyssal-descent/choose-character']}>
        <Routes>
          <Route
            path="/explore/:slug/choose-character"
            element={<StarterCharacterSelectionPage />}
          />
          <Route path="/explore/:slug" element={<LocationCapture label="campaign detail page" />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('campaign detail page')).toBeInTheDocument();
    expect(navTarget.pathname).toBe('/explore/abyssal-descent');
    expect(navTarget.hash).toBe('#heroes');
  });

  it('shows the heroes-error banner with Try again, never a full-page error', () => {
    state.campaign = campaign({});
    state.templatesError = new Error('boom');
    renderPage();

    expect(screen.getByText('We could not load the heroes.')).toBeInTheDocument();
    expect(
      screen.getByText('Try again. If it keeps failing, pick another campaign.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Something Went Wrong')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Try again'));
    expect(state.retry).toHaveBeenCalledTimes(1);
  });

  it('shows the gold sign-in banner on a 401 from the templates call', () => {
    state.campaign = campaign({});
    state.templatesError = Object.assign(new Error('unauthorized'), { status: 401 });
    renderPage();

    expect(screen.getByText('Your sign-in has expired.')).toBeInTheDocument();
    expect(screen.getByText('Sign in again to pick a hero.')).toBeInTheDocument();
    // #1122: the return chain is real now (login carries returnTo, and the
    // callback navigates back here), so the return promise is restored.
    expect(screen.getByText('You come back to this page.')).toBeInTheDocument();
    expect(screen.queryByText('Something Went Wrong')).not.toBeInTheDocument();
  });

  it('shows the sign-in banner on a 401 from the start call, not the failed banner', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.seed.mockRejectedValue(Object.assign(new Error('unauthorized'), { status: 401 }));
    renderPage();

    fireEvent.click(screen.getByText('Play as Bram'));

    expect(await screen.findByText('Your sign-in has expired.')).toBeInTheDocument();
    expect(screen.queryByText('We could not start the adventure.')).not.toBeInTheDocument();
  });

  it('brings the start-failed message to the player who pressed at the end of the section (#2344)', async () => {
    const seen: Array<string | null> = [];
    const scroll = vi.fn(function (this: Element) {
      seen.push(this.textContent);
    });
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      state.campaign = campaign({});
      state.user = { id: 'u1' };
      state.templates = [template()];
      state.seed.mockRejectedValue(new Error('nope'));
      renderPage();
      fireEvent.click(screen.getByText('Play as Bram'));
      await screen.findByText('We could not start the adventure.');
      expect(seen).toEqual([expect.stringContaining('We could not start the adventure.')]);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('shows the start-failed banner with a retry that succeeds', async () => {
    state.campaign = campaign({});
    state.user = { id: 'u1' };
    state.templates = [template()];
    state.seed.mockRejectedValueOnce(new Error('nope'));
    renderPage();

    fireEvent.click(screen.getByText('Play as Bram'));

    expect(await screen.findByText('We could not start the adventure.')).toBeInTheDocument();
    expect(screen.getByText('Nothing was lost. Try again.')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Try again'));
    expect(await screen.findByText('game page')).toBeInTheDocument();
  });

  it('shows the no-heroes state with All campaigns', () => {
    state.campaign = campaign({});
    state.templates = [];
    renderPage();

    expect(screen.getByText('Heroes for this campaign are not ready yet.')).toBeInTheDocument();
    expect(screen.getByText('Try one of the other campaigns.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All campaigns' })).toBeInTheDocument();
  });

  it('shows skeleton cards while heroes load, with the header visible', () => {
    state.campaign = campaign({});
    state.templatesLoading = true;
    renderPage();

    expect(screen.getByRole('heading', { name: 'Choose your hero' })).toBeInTheDocument();
    expect(screen.queryByText(/Play as/)).not.toBeInTheDocument();
  });
});

describe('CampaignDetailPage document title (#1605)', () => {
  it('renders without throwing when title is null', async () => {
    state.campaign = campaign({ title: null as unknown as string });
    renderPage();
    expect(screen.getByText('A banquet that never ends.')).toBeInTheDocument();
    await waitFor(() => {
      expect(document.title).toBe('Infinite Realms');
    });
  });

  it('renders without throwing when title is undefined', async () => {
    state.campaign = campaign({ title: undefined as unknown as string });
    renderPage();
    expect(screen.getByText('A banquet that never ends.')).toBeInTheDocument();
    await waitFor(() => {
      expect(document.title).toBe('Infinite Realms');
    });
  });

  it('renders without throwing when title is not a string', async () => {
    state.campaign = campaign({ title: 42 as unknown as string });
    renderPage();
    expect(screen.getByText('A banquet that never ends.')).toBeInTheDocument();
    await waitFor(() => {
      expect(document.title).toBe('Infinite Realms');
    });
  });

  it('sets document.title with the normal title', async () => {
    state.campaign = campaign({ title: 'The Eternal Feast' });
    renderPage();
    await waitFor(() => {
      expect(document.title).toBe('The Eternal Feast | Infinite Realms');
    });
  });

  describe('CampaignDetailPage public layout (#1664, #1679)', () => {
    it('shows the tagline as a second line only when it differs from the title', () => {
      state.campaign = campaign({ title: 'The Eternal Feast', tagline: 'The Eternal Feast' });
      const { container } = renderPage();

      expect(screen.getByRole('heading', { name: 'The Eternal Feast' })).toBeInTheDocument();
      expect(container.querySelector('p.line-clamp-3')).toBeNull();
    });

    it('keeps a tagline that says something the title does not', () => {
      state.campaign = campaign({
        title: 'The Eternal Feast',
        tagline: 'A feast that never ends.',
      });
      const { container } = renderPage();

      expect(container.querySelector('p.line-clamp-3')).toHaveTextContent(
        'A feast that never ends.',
      );
    });

    it('gives the back link and the footer link 44 px tap targets', () => {
      state.campaign = campaign({});
      renderPage();

      expect(
        within(screen.getByTestId('campaign-banner')).getByRole('link', { name: 'All campaigns' }),
      ).toHaveClass('min-h-11');
      const footerText = screen.getByText(/All rights reserved\./);
      expect(footerText.querySelector('a')).toHaveClass('min-h-11');
    });
  });
});

describe("the game's code comes while the page is read (#2357)", () => {
  it('asks for it once, when the heroes are on the page', () => {
    state.fetchWhenIdle.mockClear();
    state.campaign = campaign({});
    state.templatesLoading = true;
    const page = renderPage();
    expect(state.fetchWhenIdle).not.toHaveBeenCalled();
    page.unmount();

    state.templatesLoading = false;
    state.templates = [template(), template({ id: 't2', name: 'Ada' })];
    renderPage();
    expect(state.fetchWhenIdle).toHaveBeenCalledTimes(1);
    expect(state.fetchWhenIdle).toHaveBeenCalledWith(state.loadGamePage);
  });
});

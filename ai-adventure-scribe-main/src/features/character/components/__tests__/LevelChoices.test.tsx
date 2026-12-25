import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ABILITY_SCORE_CHOICE_BODY,
  EXPERTISE_CHOICE_BODY,
  FIGHTING_STYLE_CHOICE_BODY,
  HUNTERS_PREY_CHOICE_BODY,
  INVOCATION_CHOICE_BODY,
  METAMAGIC_CHOICE_BODY,
  SPELL_CHOICE_BODY,
  SUBCLASS_CHOICE_BODY,
} from '../../../../../shared/test-fixtures/level-choice';
import { LevelChoices } from '../LevelChoices';

import type { LevelChoices as LevelChoicesData } from '../../../../../shared/level-up-choices';

const fetchSpy = vi.hoisted(() => vi.fn());
vi.mock('@/infrastructure/api/rest-client', () => ({
  fetchWithAuth: fetchSpy,
  SessionExpiredError: class extends Error {},
}));
vi.mock('@/infrastructure/api/request-id-log', () => ({ logServerRequestId: vi.fn() }));
vi.mock('@/lib/auth-gate', () => ({ waitForAuth: vi.fn(async () => undefined) }));

const reply = (body: unknown, status = 200) => ({
  ok: status < 400,
  status,
  headers: new Headers(),
  json: async () => body,
  text: async () => JSON.stringify(body),
});

/** The shape GET /level-choices answers (level-up.real-db.test.ts checks the server side). */
const answer = (levels: number[]): LevelChoicesData => ({
  owed: [...levels.map((level) => ({ kind: 'ability-score' as const, level }))],
  abilityScores: {
    className: 'Fighter',
    scores: {
      strength: 19,
      dexterity: 20,
      constitution: 15,
      intelligence: 9,
      wisdom: 10,
      charisma: 8,
    },
    constitutionHitPoints: [4, 4],
  },
});

const posts = () =>
  (fetchSpy.mock.calls as [string, RequestInit][]).filter(([, init]) => init?.method === 'POST');
const open = async () => fireEvent.click(await screen.findByRole('button', { name: 'Choose' }));
const pick = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }));

describe('LevelChoices (#2232)', () => {
  let owedLevels: number[];
  let refusal: string | undefined;
  let serverRaised: Record<string, number>;

  beforeEach(() => {
    owedLevels = [4];
    refusal = undefined;
    serverRaised = { constitution: 17 };
    fetchSpy.mockReset();
    fetchSpy.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return reply(answer(owedLevels));
      if (refusal) return reply({ error: refusal, code: 'BUSINESS_LOGIC_ERROR' }, 422);
      owedLevels = owedLevels.slice(1);
      return reply({ raised: serverRaised, hitPointsGained: 4, owed: [] });
    });
  });

  it('shows nothing when no ability score improvement is owed', async () => {
    owedLevels = [];
    const { container } = render(<LevelChoices characterId="char-1" />);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the result first, sends the exact body, then offers the next choice', async () => {
    owedLevels = [4, 8, 12];
    const refreshed = vi.fn();
    window.addEventListener('character-state-updated', refreshed);
    render(<LevelChoices characterId="char-1" />);
    expect(await screen.findByText('2 more choices wait after this one.')).toBeInTheDocument();
    await open();
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    pick(/Constitution/);
    expect(screen.getByText('15 → 17')).toBeInTheDocument();
    expect(screen.getByText('Constitution modifier: +2 → +3')).toBeInTheDocument();
    expect(screen.getByText('Hit points: +4')).toBeInTheDocument();
    pick(/^Raise Constitution to 17$/);

    expect(
      await screen.findByText('Constitution is now 17. You gain 4 hit points.'),
    ).toBeInTheDocument();
    expect(posts()).toHaveLength(1);
    expect(posts()[0][0]).toContain('/v1/characters/char-1/level-choices');
    expect(JSON.parse(posts()[0][1].body as string)).toEqual(ABILITY_SCORE_CHOICE_BODY);
    expect(refreshed).toHaveBeenCalled();
    expect(
      await screen.findByText('Level 8 choice: raise your ability scores'),
    ).toBeInTheDocument();
    window.removeEventListener('character-state-updated', refreshed);
  });

  it('offers the subclass with its features, and sends the exact body', async () => {
    const subclassAnswer: LevelChoicesData = {
      owed: [{ kind: 'subclass', level: 3 }],
      subclass: {
        name: 'Champion',
        features: [{ name: 'Improved Critical', level: 3, description: 'Crit on 19 or 20.' }],
      },
    };
    fetchSpy.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? reply({ raised: {}, hitPointsGained: 0, owed: [] })
        : reply(posts().length > 0 ? { owed: [] } : subclassAnswer),
    );
    render(<LevelChoices characterId="char-1" />);
    expect(await screen.findByText('Level 3 choice: choose your subclass')).toBeInTheDocument();
    await open();
    expect(screen.getByText('Improved Critical')).toBeInTheDocument();
    expect(screen.getByText('Crit on 19 or 20.')).toBeInTheDocument();
    pick(/^Choose Champion$/);
    expect(await screen.findByText('Your subclass is now Champion.')).toBeInTheDocument();
    expect(JSON.parse(posts()[0][1].body as string)).toEqual(SUBCLASS_CHOICE_BODY);
    await waitFor(() =>
      expect(screen.queryByText('Level 3 choice: choose your subclass')).not.toBeInTheDocument(),
    );
  });

  it("offers Hunter's Prey, locks what the game lacks, and sends the exact body", async () => {
    let answer: LevelChoicesData = { owed: [{ kind: 'hunters-prey', level: 3 }] };
    fetchSpy.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return reply(answer);
      answer = { owed: [] };
      return reply({ raised: {}, hitPointsGained: 0, owed: [] });
    });
    render(<LevelChoices characterId="char-1" />);
    expect(await screen.findByText("Level 3 choice: choose your Hunter's Prey")).toBeVisible();
    await open();
    expect(screen.getByRole('button', { name: 'Pick one first' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /Giant Killer.*Not in the game yet/ })).toBeDisabled();
    expect(
      screen.getByRole('radio', { name: /Horde Breaker.*Not in the game yet/ }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: /Colossus Slayer/ }));
    pick(/^Choose Colossus Slayer$/);
    expect(await screen.findByText("Your Hunter's Prey is now Colossus Slayer.")).toBeVisible();
    expect(JSON.parse(posts()[0][1].body as string)).toEqual(HUNTERS_PREY_CHOICE_BODY);
  });

  it('offers the invocation that the game has, names the others, and sends the exact body', async () => {
    let answer: LevelChoicesData = {
      owed: [{ kind: 'invocations', level: 2, count: 1, waiting: 1 }],
    };
    fetchSpy.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return reply(answer);
      answer = { owed: [] };
      return reply({ raised: {}, hitPointsGained: 0, owed: [] });
    });
    render(<LevelChoices characterId="char-1" />);
    expect(await screen.findByText('Level 2 choice: learn an Eldritch Invocation')).toBeVisible();
    await open();
    expect(screen.getByText(/The rules give you 2 picks now.*Your other pick waits/)).toBeVisible();
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    expect(screen.getByText('31 invocations are not in the game yet')).toBeVisible();
    expect(
      screen.getByText('Lifedrinker (needs Warlock level 12 and Pact of the Blade)'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pick an invocation first' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /Agonizing Blast/ }));
    pick(/^Learn Agonizing Blast$/);
    expect(await screen.findByText('You learned Agonizing Blast.')).toBeVisible();
    expect(JSON.parse(posts()[0][1].body as string)).toEqual(INVOCATION_CHOICE_BODY);
  });

  it.each([
    {
      name: 'a Fighting Style',
      entry: {
        kind: 'fighting-style' as const,
        level: 2,
        className: 'Paladin',
        held: ['dueling'],
      },
      headline: 'Level 2 choice: choose your Fighting Style',
      shown: ['Defense', 'Great Weapon Fighting', 'Protection'],
      picks: [/^Defense/],
      button: 'Choose Defense',
      body: FIGHTING_STYLE_CHOICE_BODY,
    },
    {
      name: 'Expertise',
      entry: {
        kind: 'expertise' as const,
        level: 3,
        count: 2,
        offer: ['Stealth', 'Persuasion', 'Arcana'],
      },
      headline: 'Level 3 choice: choose skills for Expertise',
      shown: ['Stealth', 'Persuasion', 'Arcana'],
      picks: [/^Stealth/, /^Persuasion/],
      button: 'Choose Stealth and Persuasion',
      body: EXPERTISE_CHOICE_BODY,
    },
    {
      name: 'Metamagic',
      entry: {
        kind: 'metamagic' as const,
        level: 3,
        count: 2,
        offer: ['empowered' as const, 'quickened' as const],
      },
      headline: 'Level 3 choice: choose your Metamagic',
      shown: ['Empowered Spell', 'Quickened Spell', 'Careful Spell'],
      picks: [/^Empowered/, /^Quickened/],
      button: 'Choose Empowered Spell and Quickened Spell',
      body: METAMAGIC_CHOICE_BODY,
    },
  ])('offers $name and sends the exact body', async (test) => {
    fetchSpy.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? reply({ raised: {}, hitPointsGained: 0, owed: [] })
        : reply({ owed: posts().length > 0 ? [] : [test.entry] }),
    );
    render(<LevelChoices characterId="char-1" />);
    expect(await screen.findByText(test.headline)).toBeVisible();
    await open();
    for (const name of test.shown) expect(screen.getByText(name)).toBeVisible();
    // What the class or the hero does not get is not there.
    expect(screen.queryByText('Archery')).not.toBeInTheDocument();
    expect(screen.queryByText('Dueling')).not.toBeInTheDocument();
    for (const locked of screen.queryAllByLabelText(/Not in the game yet/)) {
      expect(locked).toBeDisabled();
    }
    const role = test.entry.kind === 'fighting-style' ? 'radio' : 'checkbox';
    for (const name of test.picks) fireEvent.click(screen.getByRole(role, { name }));
    fireEvent.click(screen.getByRole('button', { name: test.button }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0][1].body as string)).toEqual(test.body);
  });

  it('shows the name of a skill that a premade stores as a key, and sends the key', async () => {
    fetchSpy.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? reply({ raised: {}, hitPointsGained: 0, owed: [] })
        : reply({
            owed:
              posts().length > 0
                ? []
                : [
                    {
                      kind: 'expertise',
                      level: 1,
                      count: 1,
                      offer: ['stealth', 'sleight_of_hand', 'Animal Handling'],
                    },
                  ],
          }),
    );
    render(<LevelChoices characterId="char-1" />);
    await open();
    expect(screen.getByText('Stealth')).toBeVisible();
    expect(screen.getByText('Animal Handling')).toBeVisible();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sleight of Hand' }));
    pick(/^Choose Sleight of Hand$/);
    expect(await screen.findByText('You chose Sleight of Hand.')).toBeVisible();
    expect(JSON.parse(posts()[0][1].body as string).skills).toEqual(['sleight_of_hand']);
  });

  it('a pick that waits does not stand before the others: Later, then the next one is taken', async () => {
    let owed: LevelChoicesData['owed'] = [
      { kind: 'fighting-style', level: 2, className: 'Paladin', held: [] },
      { kind: 'metamagic', level: 3, count: 1, offer: ['empowered'] },
    ];
    fetchSpy.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return reply({ owed });
      owed = [owed[0]];
      return reply({ raised: {}, hitPointsGained: 0, owed });
    });
    render(<LevelChoices characterId="char-1" />);
    await open();
    pick(/^Later$/);
    fireEvent.click(screen.getByRole('checkbox', { name: /^Empowered/ }));
    pick(/^Choose Empowered Spell$/);
    expect(await screen.findByText('You chose Empowered Spell.')).toBeVisible();
    expect(await screen.findByText('Level 2 choice: choose your Fighting Style')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Choose' })).toBeEnabled();
  });

  it('tells a hero with an unbuilt pick that it can change one time', async () => {
    fetchSpy.mockImplementation(async () =>
      reply({ owed: [{ kind: 'hunters-prey', level: 3, held: 'giant-killer' }] }),
    );
    render(<LevelChoices characterId="char-1" />);
    await open();
    expect(
      screen.getByText('Giant Killer is not in the game yet, so you can change it one time.'),
    ).toBeVisible();
  });

  it('offers the spells by level, stops at the count, and sends the exact body', async () => {
    const [shield, missile] = SPELL_CHOICE_BODY.spellIds;
    const answer: LevelChoicesData = {
      owed: [{ kind: 'spells', level: 2, count: 2 }],
      spells: [
        { id: 'a', name: 'Alarm', level: 1 },
        { id: missile, name: 'Magic Missile', level: 1 },
        { id: shield, name: 'Shield', level: 1 },
      ],
    };
    fetchSpy.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? reply({ raised: {}, hitPointsGained: 0, owed: [] })
        : reply(posts().length > 0 ? { owed: [] } : answer),
    );
    render(<LevelChoices characterId="char-1" />);
    expect(await screen.findByText('Level 2 choice: learn 2 new spells')).toBeInTheDocument();
    await open();
    expect(screen.getByRole('button', { name: 'Pick a spell first' })).toBeDisabled();
    expect(screen.getByText(/^Three darts of force always hit/)).toBeInTheDocument();
    expect(screen.getByText('Full rule: Magic Missile').closest('details')).not.toHaveAttribute(
      'open',
    );
    expect(screen.queryByText(/lists of other classes/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /Shield/ }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'missile' } });
    expect(screen.queryByRole('checkbox', { name: /Alarm/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /Magic Missile/ }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    expect(screen.getByRole('checkbox', { name: /Alarm/ })).toBeDisabled();
    expect(screen.getByText('Picked 2 of 2: Shield, Magic Missile')).toBeInTheDocument();
    pick(/^Learn /);
    expect(await screen.findByText('You learned Shield, Magic Missile.')).toBeInTheDocument();
    expect(JSON.parse(posts()[0][1].body as string)).toEqual(SPELL_CHOICE_BODY);
  });

  it('tells a bard that spells of other classes are not in the game', async () => {
    const answer: LevelChoicesData = {
      owed: [{ kind: 'spells', level: 10, count: 2 }],
      spells: [{ id: 'a', name: 'Sleep', level: 1 }],
      otherLists: true,
    };
    fetchSpy.mockImplementation(async () => reply(answer));
    render(<LevelChoices characterId="char-1" />);
    await open();
    expect(screen.getByText(/lists of other classes.*not in the game yet/)).toBeInTheDocument();
  });

  const subclassReply = (name: string, features: { name: string; level: number }[]) =>
    fetchSpy.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? reply({ raised: {}, hitPointsGained: 0, owed: [] })
        : reply({
            owed: posts().length > 0 ? [] : [{ kind: 'subclass', level: 3 }],
            subclass: {
              name,
              features: features.map((feature) => ({ ...feature, description: 'The whole rule.' })),
            },
          }),
    );

  it('leads with a plain line, keeps the full rule below, and names a pick the game lacks', async () => {
    subclassReply('Champion', [
      { name: 'Remarkable Athlete', level: 7 },
      { name: 'Additional Fighting Style', level: 10 },
    ]);
    render(<LevelChoices characterId="char-1" />);
    await open();
    expect(screen.getByText(/^You are better at Strength, Dexterity/)).toBeInTheDocument();
    const fullRule = screen.getByText('Full rule: Remarkable Athlete').closest('details');
    expect(fullRule).toHaveTextContent('The whole rule.');
    expect(fullRule).not.toHaveAttribute('open');
    // One of the two asks for a pick that no screen offers.
    expect(screen.getAllByText('This part is not in the game yet.')).toHaveLength(1);
  });

  it('says that the land type is not in the game', async () => {
    subclassReply('Circle of the Land', [{ name: 'Natural Recovery', level: 2 }]);
    render(<LevelChoices characterId="char-1" />);
    await open();
    expect(screen.getByText(/type of land.*not in the game yet/)).toBeInTheDocument();
  });

  it('the Features tab reads its cached rows again after a choice', async () => {
    subclassReply('Champion', []);
    const client = new QueryClient();
    client.setQueryData(['class-features', 'char-1'], { features: [] });
    client.setQueryData(['class-features', 'char-2'], { features: [] });
    render(
      <QueryClientProvider client={client}>
        <LevelChoices characterId="char-1" />
      </QueryClientProvider>,
    );
    await open();
    expect(client.getQueryState(['class-features', 'char-1'])?.isInvalidated).toBe(false);
    pick(/^Choose Champion$/);
    await screen.findByText('Your subclass is now Champion.');
    expect(client.getQueryState(['class-features', 'char-1'])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['class-features', 'char-2'])?.isInvalidated).toBe(false);
  });

  it('+1 to two scores: a third pick replaces the first, and 20 is the limit', async () => {
    render(<LevelChoices characterId="char-1" />);
    await open();
    // +2 would pass 20.
    expect(screen.getByRole('button', { name: /Strength/ })).toBeDisabled();
    pick(/\+1 to two/);
    expect(screen.getByRole('button', { name: /Strength/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Dexterity/ })).toBeDisabled();
    pick(/Wisdom/);
    expect(screen.getByText('Pick one more ability score.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    pick(/Strength/);
    pick(/Intelligence/);
    expect(screen.getByText('Intelligence modifier: -1 → +0')).toBeInTheDocument();
    pick(/^Raise Strength to 20 and Intelligence to 10$/);
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(JSON.parse(posts()[0][1].body as string).increases).toEqual({
      strength: 1,
      intelligence: 1,
    });
  });

  it("says the server's score when another tab changed it first", async () => {
    serverRaised = { constitution: 19 };
    render(<LevelChoices characterId="char-1" />);
    await open();
    pick(/Constitution/);
    pick(/^Raise /);
    expect(await screen.findByText(/Constitution is now 19/)).toBeInTheDocument();
  });

  it('drops a choice that another tab already took', async () => {
    refusal = 'This hero does not owe that choice';
    render(<LevelChoices characterId="char-1" />);
    await open();
    pick(/Constitution/);
    owedLevels = [];
    pick(/^Raise /);
    // The picker that asked is gone; the reason stays, and has the focus.
    await waitFor(() => expect(screen.queryByRole('button')).not.toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent(refusal);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
  });

  it('a refused choice that is gone does not open the next one', async () => {
    refusal = 'This hero does not owe that choice';
    owedLevels = [4, 8];
    render(<LevelChoices characterId="char-1" />);
    await open();
    pick(/Constitution/);
    owedLevels = [8];
    pick(/^Raise /);
    expect(await screen.findByText('Level 8 choice: raise your ability scores')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(refusal);
    expect(screen.getByRole('button', { name: 'Choose' })).toBeInTheDocument();
  });

  it('moves the focus when the pressed button goes away', async () => {
    owedLevels = [4, 8];
    render(<LevelChoices characterId="char-1" />);
    await open();
    expect(screen.getByText('Level 4 choice: raise your ability scores')).toHaveFocus();
    // Later goes to the next one, and after the last one it closes.
    pick(/^Later$/);
    expect(screen.getByText('Level 8 choice: raise your ability scores')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Later' })).toBeInTheDocument();
    pick(/^Later$/);
    expect(screen.getByText('Level 4 choice: raise your ability scores')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose' })).toHaveFocus();
    for (const level of [4, 8]) {
      pick(/^Choose$/);
      pick(/Constitution/);
      pick(/^Raise /);
      if (level === 4) {
        await waitFor(() =>
          expect(screen.getByText('Level 8 choice: raise your ability scores')).toHaveFocus(),
        );
      }
    }
    // Nothing more is owed: the result line has it.
    await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());
  });

  it('waits for the end of a fight', async () => {
    fetchSpy.mockResolvedValue(reply({ ...answer([4]), inCombat: true }));
    render(<LevelChoices characterId="char-1" />);
    expect(await screen.findByRole('button', { name: 'Choose after the fight' })).toBeDisabled();
  });

  it('marks the main score of the class, and says when a raise gives no new bonus', async () => {
    render(<LevelChoices characterId="char-1" />);
    await open();
    expect(
      screen.getByRole('button', { name: /Strength.*Main score for a Fighter/ }),
    ).toBeVisible();
    expect(screen.getAllByText(/Main score/)).toHaveLength(1);
    pick(/\+1 to two/);
    pick(/Wisdom/);
    expect(
      screen.getByText('Wisdom modifier: stays +0, no new bonus until 12'),
    ).toBeInTheDocument();
  });

  it('keeps the pick and says why when the server refuses', async () => {
    refusal = 'Make this choice after the fight ends';
    render(<LevelChoices characterId="char-1" />);
    await open();
    pick(/Constitution/);
    pick(/^Raise /);
    expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    expect(screen.getByText('15 → 17')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Raise Constitution/ })).toBeEnabled();
  });
});

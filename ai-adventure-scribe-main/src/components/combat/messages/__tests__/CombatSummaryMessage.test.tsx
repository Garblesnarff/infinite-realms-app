import { render, screen, within } from '@testing-library/react';
import { describe, it, expect } from 'vitest';

import { CombatSummaryMessage } from '@/components/combat/messages/CombatSummaryMessage';

/**
 * #570: The Combat Summary card must render the server damage-summary payload.
 * Regression test for the "shows then vanishes" bug: the card renders from
 * `message.context.combatData.summary`, which the message queue was stripping
 * on persistence — the card appeared optimistically, then the refetched row
 * (without combatData) rendered as plain "Combat has ended." text.
 */
describe('CombatSummaryMessage', () => {
  const summary = {
    rounds: 2,
    totalDamage: 15,
    participants: [
      { name: 'Hero', damageDealt: 15, damageTaken: 3, status: 'ok' },
      { name: 'Goblin', damageDealt: 3, damageTaken: 15, status: 'dead' },
    ],
    outcome: 'Combat concluded',
  };

  it('renders the summary header, rounds, total damage and outcome', () => {
    render(<CombatSummaryMessage summary={summary} />);
    expect(screen.getByText('Combat Summary')).toBeInTheDocument();
    // Rounds / Total Damage labels with values (values are in the same div as the label)
    const roundsDiv = screen.getByText(/Rounds:/).closest('div');
    expect(roundsDiv).toHaveTextContent('2');
    const damageDiv = screen.getByText(/Total Damage:/).closest('div');
    expect(damageDiv).toHaveTextContent('15');
    expect(screen.getByText('Combat concluded')).toBeInTheDocument();
  });

  it('labels each hit with the event round and keeps foe damage out of the total (#974)', () => {
    // Player hits 8, 10 and 11 across three rounds. The foe's 6 in round 2 is its own row.
    render(
      <CombatSummaryMessage
        summary={{
          rounds: 3,
          totalDamage: 29,
          hits: [
            { round: 1, side: 'player', damage: 8, label: 'R1' },
            { round: 2, side: 'player', damage: 10, label: 'R2' },
            { round: 2, side: 'npc', damage: 6, label: 'R2' },
            { round: 3, side: 'player', damage: 11, label: 'R3' },
          ],
          participants: [
            { name: 'Hero', damageDealt: 29, damageTaken: 6, status: 'ok' },
            { name: 'Goblin', damageDealt: 6, damageTaken: 29, status: 'dead' },
          ],
          outcome: 'Combat concluded',
        }}
      />,
    );
    expect(screen.getAllByText('R2')).toHaveLength(2);
    expect(screen.getByText('R1')).toBeInTheDocument();
    expect(screen.getByText('R3')).toBeInTheDocument();
    const damageDiv = screen.getByText(/Total Damage:/).closest('div');
    expect(damageDiv).toHaveTextContent('Total Damage: 29');
    expect(damageDiv).not.toHaveTextContent('35');
    expect(screen.queryByText(/all combatants/)).toBeNull();
  });

  it('says that a hero hit his own side, and leaves it out of both totals (#2373)', () => {
    render(
      <CombatSummaryMessage
        summary={{
          rounds: 1,
          totalDamage: 28,
          hits: [
            { round: 1, side: 'player', damage: 28, label: 'R1' },
            { round: 1, side: 'player', damage: 14, label: 'R1', toOwnSide: true },
            { round: 1, side: 'npc', damage: 5, label: 'R1' },
            { round: 1, side: 'npc', damage: 3, label: 'R1', toOwnSide: true },
          ],
          participants: [{ name: 'Ilse', damageDealt: 28, damageTaken: 19, status: 'ok' }],
          outcome: 'Combat concluded',
        }}
      />,
    );
    const rows = within(screen.getByRole('list', { name: 'Damage by round' }));
    expect(rows.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'R1 · your side dealt 28',
      'R1 · your side dealt 14 to itself',
      'R1 · foes dealt 5',
      'R1 · foes dealt 3 to themselves',
    ]);
    expect(screen.getByText(/Foes' damage:/).closest('div')).toHaveTextContent('5');
  });

  it('tells the fight in round order, with the quiet round and both totals (#2133)', () => {
    // The reported fight: 5 and 15 dealt, 2, 2 and 1 taken, nobody hit in round 4. The rows are
    // newest first, as cards saved before the fix hold them.
    render(
      <CombatSummaryMessage
        summary={{
          rounds: 5,
          totalDamage: 20,
          hits: [
            { round: 5, side: 'player', damage: 15, label: 'R5' },
            { round: 3, side: 'npc', damage: 1, label: 'R3' },
            { round: 2, side: 'player', damage: 5, label: 'R2' },
            { round: 2, side: 'npc', damage: 2, label: 'R2' },
            { round: 1, side: 'npc', damage: 2, label: 'R1' },
          ],
          participants: [
            { name: 'Hero', damageDealt: 20, damageTaken: 5, status: 'ok' },
            { name: 'Ape', damageDealt: 5, damageTaken: 20, status: 'dead' },
          ],
          outcome: 'Combat concluded',
        }}
      />,
    );
    const rows = within(screen.getByRole('list', { name: 'Damage by round' }));
    expect(rows.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'R1 · foes dealt 2',
      'R2 · your side dealt 5',
      'R2 · foes dealt 2',
      'R3 · foes dealt 1',
      'R4 · no damage',
      'R5 · your side dealt 15',
    ]);
    expect(screen.getByText(/Total Damage:/).closest('div')).toHaveTextContent(
      "Your side's Total Damage: 20",
    );
    expect(screen.getByText(/Foes' damage:/).closest('div')).toHaveTextContent("Foes' damage: 5");
  });

  it('renders each participant with damage dealt, taken and status', () => {
    render(<CombatSummaryMessage summary={summary} />);
    expect(screen.getByText('Hero')).toBeInTheDocument();
    expect(screen.getByText('Goblin')).toBeInTheDocument();
    expect(screen.getByText('-3 HP')).toBeInTheDocument();
    expect(screen.getByText('+15 DMG')).toBeInTheDocument();
    expect(screen.getByText('ok')).toBeInTheDocument();
    expect(screen.getByText('dead')).toBeInTheDocument();
  });

  it('renders the timestamp when provided', () => {
    render(<CombatSummaryMessage summary={summary} timestamp="14:32" />);
    expect(screen.getByText('14:32')).toBeInTheDocument();
  });
});

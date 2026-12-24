import { describe, expect, test } from 'bun:test';

import { deadPersonSpellings } from '../../../../shared/dead-person-spellings.js';
import { withoutRevivingSentences } from '../narrative/ledger-death-rule.js';

const DEAD = ['dutch pellam', 'aldous crane'];

const contradictsLedgerDeath = (content: string, dead: string[], known?: string[]): boolean =>
  withoutRevivingSentences(content, dead, known) !== content;

describe('ledger death rule (#2177)', () => {
  test.each([
    'Dutch Pellam, the victor of the duel, is alive and wounded',
    'Dutch is grinning; not a killing blow.',
    'The victor is Dutch Pellam.',
    'Aldous Crane, present at the gate of the arena',
    'Aldous Crane dodges the greatsword with ease',
    'Dutch Pellam, bloodied and alive, lifts his head.',
    'Dutch Pellam fell from the stands and grins at the crowd.',
    'The lamp fell and Dutch Pellam grins at the crowd.',
    'The lantern is gone and Dutch Pellam grins at the crowd.',
    'Crane smiles and pours the wine',
  ])('contradicts: %s', (content) => {
    expect(contradictsLedgerDeath(content, DEAD)).toBe(true);
  });

  test.each([
    '',
    'Aldous Crane, the Marshal of the Ring, has died',
    "Aldous Crane's remark about finishing the duel quickly",
    "Aldous Crane's warning to Brisa Tolland about the consequences",
    'Brisa Tolland stands over Dutch Pellam',
    'Dutch Pellam fell; Merrit was the victor.',
    "Dutch Pellam fell to Aldous's blade, and the victor bowed.",
    'Dutch Pellam is in the ground now.',
    'Dutch Pellam was present at his burial.',
    'Dutch Pellam lies still while the crowd waits',
    'Merrit mourns Dutch Pellam and Aldous Crane, who stood here',
    'I lower my greatsword, check Dutch, and look to Merrit',
    'The dutch oven sits on the fire',
    'Dutch Pellam fell and the crowd says he is gone.',
    'Aldous Vane, present at the gate, offers a deal',
    'Dutch Pellam is gone, his sword still stands in the hall.',
    'Dutch Pellam fell at the gate that his son still watches.',
    `Brisa Tolland walks to the gate. ${'The crowd cheers. '.repeat(2000)}`,
  ])('agrees: %s', (content) => {
    expect(contradictsLedgerDeath(content, DEAD)).toBe(false);
  });

  test('a living namesake known to the game is left alone', () => {
    const known = ['Aldous Crane', 'Aldous Vane', 'Sir Aldous Crane', 'Dutch Pellam'];
    expect(deadPersonSpellings('Aldous Crane', known)).toEqual(['aldous crane', 'crane']);
    expect(deadPersonSpellings('Dutch Pellam', known)).toEqual(['dutch pellam', 'dutch', 'pellam']);
    expect(deadPersonSpellings('Brother Aldous of the Marsh')).toEqual([
      'brother aldous of the marsh',
      'aldous',
    ]);
    for (const row of ['Aldous offers a deal at the gate', 'Aldous Vane offers a deal']) {
      expect(contradictsLedgerDeath(row, DEAD, known)).toBe(false);
    }
    expect(contradictsLedgerDeath('Crane waits at the gate', DEAD, known)).toBe(true);
  });

  test('a creature or a job is not one person', () => {
    for (const name of ['goblin 2', 'giant rat', 'bandit', 'guard', 'the figure']) {
      expect(deadPersonSpellings(name)).toEqual([]);
    }
    expect(deadPersonSpellings('Old Mother Cairn')).toEqual(['old mother cairn', 'cairn']);
  });

  test('a summary keeps its other sentences', () => {
    expect(withoutRevivingSentences('The party won. Dutch Pellam waits at the gate.', DEAD)).toBe(
      'The party won.',
    );
  });
});

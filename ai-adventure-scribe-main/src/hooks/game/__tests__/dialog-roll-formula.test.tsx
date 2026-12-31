/**
 * #2614. The dialog formula comes from the real queue producer
 * (useAiRollProcessor → the pending roll requestDiceRoll stores → useMessageDiceRolls)
 * and the real dialog hook. The engine total is the server modifier added to the
 * same die: calculateCompanionRollModifier for saves, ability checks and skills,
 * resolveAttackRules for attacks.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  companionModifier,
  dialogFormula,
  dialogRequestFromQueue,
  expectTotalEqualsEngine,
  queueRoll,
  rogueCharacter,
  scoresOf,
  sheetCharacter,
} from './dialog-roll-formula.fixture';
import { resolveAttackRules } from '../../../../server-bun/src/services/combat/combat-rules';

import { DiceRollRequest } from '@/components/game/DiceRollRequest';

vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: vi.fn(),
  useOptionalCharacter: () => null,
}));
vi.mock('@/contexts/GameContext', () => ({ useGame: vi.fn() }));
vi.mock('@/hooks/combat/use-player-roll-host', () => ({
  settleCombatAttackRoll: vi.fn(() => false),
  settleCombatCheckRoll: vi.fn(() => false),
  settleCombatInitiativeRoll: vi.fn(() => false),
}));
vi.mock('@/services/combat/player-roll-bridge', () => ({
  hasPendingPlayerRoll: vi.fn(() => false),
}));
vi.mock('@/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/utils/error-handler', () => ({ handleAsyncError: vi.fn() }));

describe('dialog roll formula (#2614)', () => {
  const character = sheetCharacter();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rolls a DEX save 1d20 as 1d20+4 and the dialog total equals the engine total', () => {
    const queued = queueRoll(character, {
      type: 'save',
      formula: '1d20',
      purpose: 'Dexterity saving throw',
    });
    expect(queued.rollConfig.modifier).toBe(0);
    const request = dialogRequestFromQueue(queued);
    expect(request.formula).toBe('1d20+0');
    const formula = dialogFormula(character, request);
    expect(companionModifier('save', 'dexterity', character).modifier).toBe(4);
    expect(formula).toBe('1d20+4');
    expectTotalEqualsEngine(formula, 4);
    render(<DiceRollRequest request={request} onResult={vi.fn()} />);
    expect(
      screen.getByRole('button', { name: /roll 1d20\+4 for dexterity saving throw/i }),
    ).toBeInTheDocument();
  });

  // #2383: the page shows "1d20" for a known bonus of 0 and "1d20+0" for a roll that names no
  // ability, so the words of the formula do not say if the bonus is known.
  it.each([
    ['Constitution check', '1d20', 'Your roll is 1d20. Enter a total from 1 to 20.', '20'],
    ['Luck check', '1d20+0', 'Your roll is 1d20 and your bonus. Enter a total from 1 to 37.', '23'],
  ])('%s: a typed total has the limit of this roll', (purpose, formula, refusal, highest) => {
    const request = dialogRequestFromQueue(
      queueRoll(character, { type: 'check', formula: '1d20', purpose }),
    );
    expect(dialogFormula(character, request)).toBe(formula);
    const onResult = vi.fn();
    render(<DiceRollRequest request={request} onResult={onResult} />);
    fireEvent.click(screen.getByRole('button', { name: /enter my own roll/i }));
    const box = screen.getByLabelText(/Enter your roll result:/i);
    fireEvent.change(box, { target: { value: '38' } });
    fireEvent.click(screen.getByRole('button', { name: /Submit/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(refusal);
    expect(onResult).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: highest } });
    fireEvent.click(screen.getByRole('button', { name: /Submit/i }));
    expect(onResult).toHaveBeenCalledWith(Number(highest));
  });

  it('uses the bare ability modifier for a WIS save without proficiency', () => {
    const queued = queueRoll(character, {
      type: 'save',
      formula: '1d20',
      purpose: 'Wisdom saving throw',
    });
    const formula = dialogFormula(character, dialogRequestFromQueue(queued));
    const engine = companionModifier('save', 'wisdom', character);
    expect(engine.isProficient).toBe(false);
    expect(engine.modifier).toBe(1);
    expect(formula).toBe('1d20+1');
    expectTotalEqualsEngine(formula, engine.modifier);
  });

  it('leaves an ability check on the modifier the queue already applied', () => {
    const queued = queueRoll(character, {
      type: 'check',
      formula: '1d20',
      purpose: 'Dexterity check',
    });
    expect(queued.rollConfig.modifier).toBe(2);
    const request = dialogRequestFromQueue(queued);
    expect(request.formula).toBe('1d20+2');
    const formula = dialogFormula(character, request);
    expect(formula).toBe(`1d20+${queued.rollConfig.modifier}`);
    expect(companionModifier('ability', 'dexterity', character).modifier).toBe(
      queued.rollConfig.modifier,
    );
    expectTotalEqualsEngine(formula, queued.rollConfig.modifier);
  });

  it('leaves a skill check on the modifier the queue already applied', () => {
    const queued = queueRoll(character, {
      type: 'skill_check',
      formula: '1d20',
      purpose: 'Stealth check',
    });
    expect(queued.rollConfig.modifier).toBe(4);
    const request = dialogRequestFromQueue(queued);
    expect(request.formula).toBe('1d20+4');
    const formula = dialogFormula(character, request);
    expect(formula).toBe(`1d20+${queued.rollConfig.modifier}`);
    expect(companionModifier('skill', 'stealth', character).modifier).toBe(
      queued.rollConfig.modifier,
    );
    expectTotalEqualsEngine(formula, queued.rollConfig.modifier);
  });

  it("rolls a Thieves' Tools check with the tool proficiency (#759)", () => {
    const rogue = rogueCharacter();
    const queued = queueRoll(rogue, {
      type: 'check',
      formula: '1d20',
      purpose: "Thieves' Tools check to pick the pantry door lock",
    });
    expect(queued.rollConfig.modifier).toBe(4);
    const request = dialogRequestFromQueue(queued);
    expect(request.formula).toBe('1d20+4');
    expect(dialogFormula(rogue, request)).toBe('1d20+4');
  });

  it.each([
    ['Gaming Set (cards) check', ['One type of gaming set'], 'Deck Of Cards', 2],
    ['Gaming Set (cards) check', [], 'Deck Of Cards', 0],
    ['Gaming Set (dice) check', ['One type of gaming set'], 'Deck Of Cards', 0],
    [
      'Sleight of Hand check using thieves’ tools',
      ["Thieves' tools", 'One type of gaming set'],
      'Deck Of Cards',
      4,
    ],
  ])('background tool queue and dialog: %s / %j / %s -> +%i', (purpose, tools, itemName, bonus) => {
    const criminal = {
      ...rogueCharacter(tools),
      inventory: [{ itemId: 'cards', itemName, quantity: 1, equipped: false }],
    };
    const queued = queueRoll(criminal, { type: 'skill_check', formula: '1d20+0', purpose });
    expect(queued.rollConfig.modifier).toBe(bonus);
    const request = dialogRequestFromQueue(queued);
    expect(dialogFormula(criminal, request)).toBe(bonus ? `1d20+${bonus}` : '1d20');
  });

  it.each([
    [[], ['Sleight of Hand']],
    [["Thieves' Tools"], ['Sleight of Hand']],
  ])('keeps proficient skill with tool mention: %j / %j', (tools, skills) => {
    const character = { ...rogueCharacter(tools), skillProficiencies: skills };
    const queued = queueRoll(character, {
      type: 'check',
      formula: '1d20+0',
      purpose: "Sleight of Hand check using thieves' tools",
    });
    expect(queued.rollConfig.modifier).toBe(4);
    expect(dialogFormula(character, dialogRequestFromQueue(queued))).toBe('1d20+4');
  });

  it.each(['cards', 'dice'])(
    'does not infer a chosen gaming set when both are owned: %s',
    (kind) => {
      const character = {
        ...rogueCharacter(['One type of gaming set']),
        inventory: [
          { itemId: 'deck-of-cards', quantity: 1, equipped: false },
          { itemId: 'dice-set', quantity: 1, equipped: false },
        ],
      };
      const queued = queueRoll(character, {
        type: 'check',
        formula: '1d20+0',
        purpose: `Gaming Set (${kind}) check`,
      });
      expect(queued.rollConfig.modifier).toBe(0);
      expect(dialogFormula(character, dialogRequestFromQueue(queued))).toBe('1d20');
    },
  );

  it('keeps the bare DEX modifier for a tool check without proficiency (#759)', () => {
    const rogue = rogueCharacter([]);
    const queued = queueRoll(rogue, {
      type: 'check',
      formula: '1d20',
      purpose: "Thieves' Tools check to pick the pantry door lock",
    });
    expect(queued.rollConfig.modifier).toBe(2);
    const request = dialogRequestFromQueue(queued);
    expect(dialogFormula(rogue, request)).toBe('1d20+2');
  });

  it('rolls an attack with the attack bonus', () => {
    const queued = queueRoll(character, {
      type: 'attack',
      formula: '1d20',
      purpose: 'Longsword attack',
    });
    expect(queued.rollConfig.modifier).toBe(0);
    const request = dialogRequestFromQueue(queued);
    expect(request.formula).toBe('1d20+0');
    const formula = dialogFormula(character, request);
    const scores = scoresOf(character);
    const engine = resolveAttackRules({
      strength: scores.strength.score,
      dexterity: scores.dexterity.score,
      level: character.level ?? 1,
      baseTargetAc: 10,
      weapon: {
        id: 'longsword',
        name: 'Longsword',
        damageDice: '1d8',
        damageType: 'slashing',
        normalRange: 5,
        magicBonus: 0,
        finesse: false,
        ranged: false,
        proficient: true,
      },
    });
    expect(engine.attackBonus).toBe(5);
    expect(formula).toBe('1d20+5');
    expectTotalEqualsEngine(formula, engine.attackBonus);
  });

  it('labels a save when no character is loaded', () => {
    const queued = queueRoll(null, {
      type: 'save',
      formula: '1d20',
      purpose: 'Dexterity saving throw',
    });
    const request = dialogRequestFromQueue(queued);
    expect(request.formula).toBe('1d20+0');
    expect(dialogFormula(null, request)).toBe('modifier unknown');
    render(<DiceRollRequest request={request} onResult={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Could not calculate your bonus.');
    expect(screen.queryByRole('button', { name: /^roll /i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /dismiss roll request/i })).toBeInTheDocument();
  });

  it('does not read "strong" as Strength on a Dexterity save', () => {
    const queued = queueRoll(character, {
      type: 'save',
      formula: '1d20',
      purpose: 'Dexterity saving throw against the strong wind',
    });
    const formula = dialogFormula(character, dialogRequestFromQueue(queued));
    expect(companionModifier('save', 'dexterity', character).modifier).toBe(4);
    expect(formula).toBe('1d20+4');
  });

  it('rolls a death save as the flat d20', () => {
    const queued = queueRoll(character, {
      type: 'save',
      formula: '1d20',
      purpose: 'Death saving throw',
    });
    const request = dialogRequestFromQueue(queued);
    expect(request.formula).toBe('1d20+0');
    expect(dialogFormula(character, request)).toBe('1d20+0');
    render(<DiceRollRequest request={request} onResult={vi.fn()} />);
    expect(
      screen.getByRole('button', { name: /roll 1d20\+0 for death saving throw/i }),
    ).toBeInTheDocument();
  });

  it('keeps a damage formula', () => {
    const queued = queueRoll(character, {
      type: 'damage',
      formula: '2d6+3',
      purpose: 'Longsword damage',
    });
    expect(dialogFormula(character, dialogRequestFromQueue(queued))).toBe('2d6+3');
  });
});

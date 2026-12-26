/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable max-lines */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { describeAttackRoll } from '../../../../shared/describe-attack-roll';
import { DiceRollRequest } from '../DiceRollRequest';

import { useCharacter, useOptionalCharacter } from '@/contexts/CharacterContext';
import { useInspirationArmed } from '@/features/game-session/contexts/inspiration-armed-context';
import logger from '@/lib/logger';
import { calculateRollWithBreakdown } from '@/utils/characterModifiers';

// Mock dependencies
vi.mock('@/contexts/CharacterContext', () => ({
  useCharacter: vi.fn(),
  useOptionalCharacter: vi.fn(),
}));

vi.mock('@/features/game-session/components', () => ({
  DiceRollEmbed: ({ onRoll }: any) => (
    <div data-testid="dice-roll-embed">
      <button onClick={() => onRoll({ total: 15 })} data-testid="mock-roll-button">
        Mock Roll
      </button>
      <button onClick={() => onRoll(20)} data-testid="mock-roll-number-button">
        Mock Roll Number
      </button>
      <button onClick={() => onRoll(null)} data-testid="mock-roll-invalid-button">
        Mock Roll Invalid
      </button>
    </div>
  ),
}));

vi.mock('@/features/game-session/contexts/inspiration-armed-context', () => ({
  useInspirationArmed: vi.fn(() => ({ armed: false, arm: vi.fn(), disarm: vi.fn() })),
}));

vi.mock('@/lib/logger', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('@/utils/characterModifiers', () => ({
  calculateRollWithBreakdown: vi.fn(),
  SKILL_ABILITIES: {
    athletics: 'strength',
    stealth: 'dexterity',
  },
  calculateRollWithBreakdownActual: vi.fn(),
}));

describe('DiceRollRequest', () => {
  const mockOnManualResult = vi.fn();
  const mockOnCancel = vi.fn();

  const defaultRequest = {
    type: 'check' as const,
    formula: '1d20',
    purpose: 'Test purpose',
  };

  const mockCharacter = {
    name: 'Test Hero',
    level: 1,
    abilityScores: {
      strength: { score: 14, modifier: 2 },
      dexterity: { score: 10, modifier: 0 },
      constitution: { score: 10, modifier: 0 },
      intelligence: { score: 10, modifier: 0 },
      wisdom: { score: 10, modifier: 0 },
      charisma: { score: 10, modifier: 0 },
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (useCharacter as any).mockReturnValue({
      state: { character: mockCharacter },
    });

    (calculateRollWithBreakdown as any).mockReturnValue({
      formula: '1d20+2',
      breakdown: ['1d20', 'STR +2'],
      totalModifier: 2,
      isProficient: false,
    });
  });

  describe('advantage controls follow the die (#2068)', () => {
    const d20 = { type: 'check' as const, formula: '1d20+2', purpose: 'Stealth check' };
    const d10 = { type: 'check' as const, formula: '1d10', purpose: 'Wild surge' };
    const d100 = { type: 'check' as const, formula: '1d100', purpose: 'Percentile table' };

    it.each([
      ['d20', d20, true],
      ['d10', d10, false],
      ['d100', d100, false],
    ])('a %s request %s the Advantage controls', (_name, request, shown) => {
      (calculateRollWithBreakdown as any).mockReturnValue({
        formula: request.formula,
        breakdown: [request.formula],
        totalModifier: 0,
        isProficient: false,
      });
      render(<DiceRollRequest request={request} onResult={mockOnManualResult} />);
      expect(screen.queryByRole('button', { name: /Enable Advantage/ }) !== null).toBe(shown);
      expect(screen.queryByRole('button', { name: /Enable Disadvantage/ }) !== null).toBe(shown);
    });

    it('a d100 request that arrives with advantage set does not roll with it', () => {
      (calculateRollWithBreakdown as any).mockReturnValue({
        formula: '1d100',
        breakdown: ['1d100'],
        totalModifier: 0,
        isProficient: false,
      });
      render(
        <DiceRollRequest request={{ ...d100, advantage: true }} onResult={mockOnManualResult} />,
      );
      expect(screen.queryByRole('button', { name: /Disable Advantage/ })).toBeNull();
    });
  });

  it('keeps a text separator between a weapon and its roll formula', () => {
    render(
      <DiceRollRequest
        request={{ ...defaultRequest, purpose: 'Quarterstaff' }}
        onResult={mockOnManualResult}
      />,
    );

    expect(screen.getByTestId('roll-details').textContent).toContain('Quarterstaff 1d20+2');
  });

  it('renders correctly with default request', () => {
    render(<DiceRollRequest request={defaultRequest} onResult={mockOnManualResult} />);

    expect(screen.getByText('Your roll')).toBeInTheDocument();
    expect(screen.getByText(/Test purpose/i)).toBeInTheDocument();
    expect(screen.getByText('1d20+2')).toBeInTheDocument();
    expect(screen.getByText('Roll d20')).toBeInTheDocument();
  });

  it('shows the engine’s disadvantage reason in the tray (#603)', () => {
    const attackRequest = {
      type: 'attack' as const,
      formula: '1d20+3',
      purpose: describeAttackRoll({
        actorLabel: 'The Seeker',
        targetLabel: 'Sentient Glaze',
        weaponName: 'Crossbow, light',
        attackBonus: 3,
        targetAc: 15,
        advantage: false,
        disadvantage: true,
        disadvantageSources: ['ranged attack with a hostile within 5 ft'],
      }),
      disadvantage: true,
    };

    render(<DiceRollRequest request={attackRequest} onResult={mockOnManualResult} />);

    expect(
      screen.getByText(/disadvantage: ranged attack with a hostile within 5 ft/i),
    ).toBeInTheDocument();
  });

  it('shows the AC badge as base AC plus cover (#1086 (e))', () => {
    render(
      <DiceRollRequest
        request={{
          type: 'attack',
          formula: '1d20+5',
          purpose: 'Longbow attack',
          ac: 14,
          coverBonus: 2,
        }}
        onResult={mockOnManualResult}
      />,
    );
    expect(screen.getByText('AC 12 +2 half cover')).toBeInTheDocument();
  });

  it('names the purpose without a bare "Purpose:" label (#2292)', () => {
    render(<DiceRollRequest request={defaultRequest} onResult={mockOnManualResult} />);

    expect(screen.getByRole('dialog', { name: 'Test purpose roll request' })).toBeInTheDocument();
    expect(screen.getByTestId('roll-details')).not.toHaveTextContent(/Purpose:/);
  });

  it('handles damage rolls without calculating modifiers', () => {
    const damageRequest = {
      type: 'damage' as const,
      formula: '2d6+3',
      purpose: 'Weapon damage',
    };

    render(<DiceRollRequest request={damageRequest} onResult={mockOnManualResult} />);

    expect(screen.getByText('2d6+3')).toBeInTheDocument();
    expect(screen.queryByText(/STR \+2/i)).not.toBeInTheDocument();
  });

  it('toggles advantage and disadvantage correctly', () => {
    render(<DiceRollRequest request={defaultRequest} onResult={mockOnManualResult} />);

    const advButton = screen.getByRole('button', { name: /Enable Advantage/i });
    const disButton = screen.getByRole('button', { name: /Enable Disadvantage/i });

    expect(advButton).toBeInTheDocument();
    expect(disButton).toBeInTheDocument();

    fireEvent.click(advButton);
    expect(screen.getByRole('button', { name: /Disable Advantage/i })).toBeInTheDocument();

    fireEvent.click(disButton);
    expect(screen.getByRole('button', { name: /Disable Disadvantage/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Enable Advantage/i })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByRole('button', { name: /Disable Disadvantage/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Toggle off
    fireEvent.click(screen.getByRole('button', { name: /Disable Disadvantage/i }));
    expect(screen.getByRole('button', { name: /Enable Disadvantage/i })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    // Toggle advantage on
    fireEvent.click(screen.getByRole('button', { name: /Enable Advantage/i }));
    expect(screen.getByRole('button', { name: /Disable Advantage/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // Toggle advantage off
    fireEvent.click(screen.getByRole('button', { name: /Disable Advantage/i }));
    expect(screen.getByRole('button', { name: /Enable Advantage/i })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('keeps the roll formula in place when the Advantage tooltip opens', async () => {
    const user = userEvent.setup();
    render(<DiceRollRequest request={defaultRequest} onResult={mockOnManualResult} />);

    const formula = screen.getByText('1d20+2');
    const rollPanel = formula.closest('[data-testid="roll-details"]');
    expect(rollPanel).not.toBeNull();

    await user.hover(screen.getByRole('button', { name: /Enable Advantage/i }));

    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('Enable Advantage');
    expect(screen.getByText('1d20+2')).toBeVisible();
    expect(rollPanel).not.toContainElement(tooltip);
  });

  it('asks for the d20 face on an engine prompt and refuses a typed total above 20 with a message (#115)', () => {
    render(
      <DiceRollRequest
        request={{
          ...defaultRequest,
          type: 'initiative',
          formula: '1d20+3',
          purpose: 'Initiative',
          engineOwned: true,
        }}
        onResult={mockOnManualResult}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: /Roll physical dice and enter result manually/i }),
    );

    const input = screen.getByLabelText(/Enter the number on the d20 \(1–20\):/);
    fireEvent.change(input, { target: { value: '23' } });
    fireEvent.click(screen.getByRole('button', { name: /Submit/i }));

    expect(mockOnManualResult).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter the number the d20 shows, from 1 to 20.',
    );

    fireEvent.change(input, { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: /Submit/i }));
    expect(mockOnManualResult).toHaveBeenCalledWith(9);
  });

  it('keeps the total entry for a narrative roll (#115)', () => {
    render(<DiceRollRequest request={defaultRequest} onResult={mockOnManualResult} />);

    fireEvent.click(
      screen.getByRole('button', { name: /Roll physical dice and enter result manually/i }),
    );

    expect(screen.getByLabelText(/Enter your roll result:/i)).toBeInTheDocument();
    expect(
      screen.queryByLabelText(/Enter the number on the d20 \(1–20\):/),
    ).not.toBeInTheDocument();

    const input = screen.getByLabelText(/Enter your roll result:/i);
    // The highest total of the 1d20+2 on the screen. 23 cannot be rolled with it (#2383).
    fireEvent.change(input, { target: { value: '23' } });
    fireEvent.click(screen.getByRole('button', { name: /Submit/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Your roll is 1d20+2. Enter a total from 3 to 22.',
    );
    expect(mockOnManualResult).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '22' } });
    fireEvent.click(screen.getByRole('button', { name: /Submit/i }));
    expect(mockOnManualResult).toHaveBeenCalledWith(22);
  });

  it('switches to manual mode, goes back, and submits a result', () => {
    render(<DiceRollRequest request={defaultRequest} onResult={mockOnManualResult} />);

    fireEvent.click(
      screen.getByRole('button', { name: /Roll physical dice and enter result manually/i }),
    );

    const input = screen.getByLabelText(/Enter your roll result:/i);
    fireEvent.change(input, { target: { value: '18' } });

    // Go back
    fireEvent.click(screen.getByRole('button', { name: /Back to Roll/i }));
    expect(screen.queryByLabelText(/Enter your roll result:/i)).not.toBeInTheDocument();

    // Go manual again and submit
    fireEvent.click(
      screen.getByRole('button', { name: /Roll physical dice and enter result manually/i }),
    );
    const input2 = screen.getByLabelText(/Enter your roll result:/i);
    fireEvent.change(input2, { target: { value: '18' } });
    fireEvent.click(screen.getByRole('button', { name: /Submit/i }));
    expect(mockOnManualResult).toHaveBeenCalledWith(18);
  });

  it('triggers auto-roll and handles completion', () => {
    render(<DiceRollRequest request={defaultRequest} onResult={mockOnManualResult} />);

    fireEvent.click(screen.getByRole('button', { name: /Roll 1d20\+2 for Test purpose/i }));

    expect(screen.getByTestId('dice-roll-embed')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mock-roll-button'));
    expect(mockOnManualResult).toHaveBeenCalledWith(15);
  });

  it('latches the roll button while the result is awaiting the server', async () => {
    let resolveSubmission!: () => void;
    const onResult = vi.fn(() => new Promise<void>((resolve) => (resolveSubmission = resolve)));
    const { rerender } = render(
      <DiceRollRequest request={defaultRequest} requestId="roll-1" onResult={onResult} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Roll 1d20\+2 for Test purpose/i }));
    const rollButton = screen.getByRole('button', { name: /Roll 1d20\+2 for Test purpose/i });
    expect(rollButton).toBeDisabled();
    expect(rollButton).toHaveTextContent('Rolling...');

    rerender(<DiceRollRequest request={defaultRequest} requestId="roll-1" onResult={onResult} />);

    expect(screen.getByRole('button', { name: /Roll 1d20\+2 for Test purpose/i })).toBeDisabled();
    fireEvent.click(screen.getByTestId('mock-roll-button'));
    expect(onResult).toHaveBeenCalledWith(15);

    resolveSubmission();
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Roll 1d20\+2 for Test purpose/i }),
      ).not.toBeDisabled();
    });
  });

  it('focuses and logs a visible roll prompt', () => {
    render(
      <DiceRollRequest
        request={defaultRequest}
        requestId="roll-42"
        onResult={mockOnManualResult}
      />,
    );

    expect(screen.getByTestId('dice-roll-request')).toHaveFocus();
    expect(screen.queryByText('Roll required')).not.toBeInTheDocument();
    expect(logger.info).toHaveBeenCalledWith('ROLL_PROMPT_SHOWN', {
      requestId: 'roll-42',
      check: 'Test purpose',
    });
  });

  it('handles auto-roll with numeric result', () => {
    render(<DiceRollRequest request={defaultRequest} onResult={mockOnManualResult} />);

    fireEvent.click(screen.getByRole('button', { name: /Roll 1d20\+2 for Test purpose/i }));
    fireEvent.click(screen.getByTestId('mock-roll-number-button'));
    expect(mockOnManualResult).toHaveBeenCalledWith(20);
  });

  it('handles auto-roll with invalid result', () => {
    render(<DiceRollRequest request={defaultRequest} onResult={mockOnManualResult} />);

    fireEvent.click(screen.getByRole('button', { name: /Roll 1d20\+2 for Test purpose/i }));
    fireEvent.click(screen.getByTestId('mock-roll-invalid-button'));
    expect(mockOnManualResult).toHaveBeenCalledWith(0);
  });

  it('handles cancellation if provided', () => {
    render(
      <DiceRollRequest
        request={defaultRequest}
        onResult={mockOnManualResult}
        onCancel={mockOnCancel}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Dismiss roll request/i }));
    expect(mockOnCancel).toHaveBeenCalled();
  });

  describe('Escape cancels a waiting roll (#84)', () => {
    const renderTray = (props: Record<string, unknown> = {}) =>
      render(
        <>
          <DiceRollRequest
            request={defaultRequest}
            requestId="roll-1"
            onResult={mockOnManualResult}
            onCancel={mockOnCancel}
            {...props}
          />
          <textarea aria-label="Message" />
          <div role="dialog" aria-label="On top">
            <button>Inside</button>
          </div>
        </>,
      );

    it('cancels once, with no confirm step, from the focus the tray takes when it opens', async () => {
      const outer = vi.fn();
      document.addEventListener('keydown', outer);
      renderTray();
      await userEvent.keyboard('{Escape}');
      document.removeEventListener('keydown', outer);
      expect(mockOnCancel).toHaveBeenCalledTimes(1);
      // One press is one action: a card or board that listens on the document does not hear it.
      expect(outer).not.toHaveBeenCalled();
    });

    it('cancels from a button of the tray, also when its tooltip is open', async () => {
      renderTray();
      await userEvent.tab();
      await userEvent.tab();
      await userEvent.tab();
      expect(screen.getByTestId('dice-roll-request')).toContainElement(
        document.activeElement as HTMLElement,
      );
      await userEvent.keyboard('{Escape}');
      expect(mockOnCancel).toHaveBeenCalledTimes(1);
    });

    it('a held key does not cancel the next roll in the queue', () => {
      renderTray();
      fireEvent.keyDown(screen.getByTestId('dice-roll-request'), { key: 'Escape', repeat: true });
      expect(mockOnCancel).not.toHaveBeenCalled();
    });

    it('does nothing while the player types in the message box', async () => {
      renderTray();
      await userEvent.type(screen.getByLabelText('Message'), 'hello{Escape}');
      expect(mockOnCancel).not.toHaveBeenCalled();
    });

    it('does nothing while focus is in a dialog on top', async () => {
      renderTray();
      await userEvent.click(screen.getByRole('button', { name: 'Inside' }));
      await userEvent.keyboard('{Escape}');
      expect(mockOnCancel).not.toHaveBeenCalled();
    });

    it('does nothing while the dice roll, nor while the result is on its way', () => {
      const { unmount } = renderTray();
      const tray = screen.getByTestId('dice-roll-request');
      fireEvent.click(screen.getByRole('button', { name: /Roll 1d20\+2 for Test purpose/i }));
      fireEvent.keyDown(tray, { key: 'Escape' });
      mockOnManualResult.mockReturnValueOnce(new Promise(() => {}));
      fireEvent.click(screen.getByTestId('mock-roll-button'));
      fireEvent.keyDown(tray, { key: 'Escape' });
      unmount();

      renderTray({ pendingRollId: 'roll-1' });
      fireEvent.keyDown(screen.getByTestId('dice-roll-request'), { key: 'Escape' });
      expect(mockOnCancel).not.toHaveBeenCalled();
    });

    it('does nothing where the tray shows no Cancel button', () => {
      const { unmount } = renderTray({ rollError: 'Roll submission failed', onRetry: vi.fn() });
      expect(screen.queryByRole('button', { name: /Cancel|Dismiss/ })).toBeNull();
      fireEvent.keyDown(screen.getByTestId('dice-roll-request'), { key: 'Escape' });
      unmount();

      renderTray();
      fireEvent.click(screen.getByRole('button', { name: /Enter my own roll/ }));
      const input = screen.getByLabelText(/Enter your roll result:/i);
      fireEvent.change(input, { target: { value: '18' } });
      expect(screen.queryByRole('button', { name: /Cancel|Dismiss/ })).toBeNull();
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(mockOnCancel).not.toHaveBeenCalled();
      expect(input).toHaveValue(18);
    });

    it('works again after "Back to Roll"', async () => {
      renderTray();
      await userEvent.click(screen.getByRole('button', { name: /Enter my own roll/ }));
      await userEvent.click(screen.getByRole('button', { name: 'Back to Roll' }));
      await userEvent.keyboard('{Escape}');
      expect(mockOnCancel).toHaveBeenCalledTimes(1);
    });

    it('does nothing when the roll cannot be cancelled', () => {
      renderTray({ onCancel: undefined });
      expect(() =>
        fireEvent.keyDown(screen.getByTestId('dice-roll-request'), { key: 'Escape' }),
      ).not.toThrow();
    });

    it('leaves other keys alone', () => {
      renderTray();
      fireEvent.keyDown(screen.getByTestId('dice-roll-request'), { key: 'a' });
      expect(mockOnCancel).not.toHaveBeenCalled();
    });
  });

  it('identifies skill check and ability correctly from purpose', () => {
    const skillRequest = {
      type: 'skill_check' as const,
      formula: 'athletics',
      purpose: 'Athletics check',
    };

    render(<DiceRollRequest request={skillRequest} onResult={mockOnManualResult} />);

    expect(calculateRollWithBreakdown).toHaveBeenCalledWith(
      mockCharacter,
      'skill',
      'strength',
      'athletics',
    );
  });

  it('identifies ability check correctly from purpose', () => {
    const abilityRequest = {
      type: 'check' as const,
      formula: '1d20',
      purpose: 'Strength check',
    };

    render(<DiceRollRequest request={abilityRequest} onResult={mockOnManualResult} />);

    expect(calculateRollWithBreakdown).toHaveBeenCalledWith(
      mockCharacter,
      'check',
      'strength',
      undefined,
    );
  });

  it('identifies ability from formula string', () => {
    const request = {
      type: 'check' as const,
      formula: '+dex',
      purpose: 'Generic check',
    };

    render(<DiceRollRequest request={request} onResult={mockOnManualResult} />);

    expect(calculateRollWithBreakdown).toHaveBeenCalledWith(
      mockCharacter,
      'check',
      'dexterity',
      undefined,
    );
  });

  it('handles error in roll calculation gracefully', () => {
    (calculateRollWithBreakdown as any).mockImplementation(() => {
      throw new Error('Test Error');
    });

    render(<DiceRollRequest request={defaultRequest} onResult={mockOnManualResult} />);

    expect(screen.getAllByText('Could not calculate your bonus.').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /^roll /i })).not.toBeInTheDocument();
  });

  it('renders different request types correctly', () => {
    const typeMap = {
      attack: 'Your roll',
      save: 'Your roll',
      initiative: 'Initiative',
      damage_taken: 'Your roll',
      skill_check: 'Your roll',
      damage: 'Your roll',
      death_save: 'Death saving throw',
    };

    Object.entries(typeMap).forEach(([type, eyebrow]) => {
      const { unmount } = render(
        <DiceRollRequest
          request={{ ...defaultRequest, type: type as any }}
          onResult={mockOnManualResult}
        />,
      );
      expect(screen.getByText(eyebrow)).toBeInTheDocument();
      unmount();
    });
  });

  it('does not keep a numeric formula when the character can supply the modifier', () => {
    const request = {
      ...defaultRequest,
      formula: '1d20+5',
    };

    render(<DiceRollRequest request={request} onResult={mockOnManualResult} />);

    expect(screen.getByText('1d20+2')).toBeInTheDocument();
    expect(calculateRollWithBreakdown).toHaveBeenCalled();
  });

  it('shows the Inspiration spend line when the character has inspiration', () => {
    (useOptionalCharacter as any).mockReturnValue({
      state: { character: { ...mockCharacter, inspiration: true } },
    });
    render(
      <DiceRollRequest request={{ ...defaultRequest, dc: 15 }} onResult={mockOnManualResult} />,
    );
    expect(
      screen.getByText('Tap the Inspiration coin to roll with advantage (2d20, keep the higher).'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
  });

  it('shows no Inspiration row without inspiration, and never "coming soon"', () => {
    (useOptionalCharacter as any).mockReturnValue({
      state: { character: { ...mockCharacter, inspiration: false } },
    });
    render(
      <DiceRollRequest request={{ ...defaultRequest, dc: 15 }} onResult={mockOnManualResult} />,
    );
    expect(screen.queryByText(/Spend Inspiration/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
  });

  it('shows the Inspiration spend line on a check with no DC or AC when the character has inspiration', () => {
    (useOptionalCharacter as any).mockReturnValue({
      state: { character: { ...mockCharacter, inspiration: true } },
    });
    render(<DiceRollRequest request={defaultRequest} onResult={mockOnManualResult} />);
    expect(
      screen.getByText('Tap the Inspiration coin to roll with advantage (2d20, keep the higher).'),
    ).toBeInTheDocument();
  });

  it('shows a DC of 0 and no DC text when the envelope sent dc: null (#2068)', () => {
    const { unmount } = render(
      <DiceRollRequest request={{ ...defaultRequest, dc: 0 }} onResult={mockOnManualResult} />,
    );
    expect(screen.getByText('DC 0')).toBeInTheDocument();
    unmount();

    render(
      <DiceRollRequest
        request={{ ...defaultRequest, dc: null as unknown as undefined }}
        onResult={mockOnManualResult}
      />,
    );
    expect(screen.queryByText(/DC/)).toBeNull();
    expect(screen.queryByText(/null/)).toBeNull();
  });

  it('handles DC and AC display', () => {
    const request = {
      ...defaultRequest,
      dc: 15,
      ac: 18,
    };

    render(<DiceRollRequest request={request} onResult={mockOnManualResult} />);

    expect(screen.getByText(/DC 15/i)).toBeInTheDocument();
    // In DiceRollRequest.tsx: {request.dc ? `DC ${request.dc}` : `AC ${request.ac}`}
    // So if both DC and AC are present, it only shows DC.
  });

  it('hides the DC/AC badge when target numbers are off (#2573)', () => {
    window.localStorage.setItem('ui:showTargetNumbers:v1', 'off');
    try {
      const request = {
        ...defaultRequest,
        dc: 15,
      };

      render(<DiceRollRequest request={request} onResult={mockOnManualResult} />);

      expect(screen.queryByText(/DC 15/i)).not.toBeInTheDocument();
      expect(screen.getByText('DC hidden · the DM knows the number')).toBeInTheDocument();
      expect(screen.getByRole('switch', { name: /show target numbers/i })).toHaveAttribute(
        'aria-checked',
        'false',
      );
      fireEvent.click(screen.getByRole('switch', { name: /show target numbers/i }));
      expect(screen.getByText(/DC 15/i)).toBeInTheDocument();
    } finally {
      window.localStorage.removeItem('ui:showTargetNumbers:v1');
    }
  });

  // --- Symbolic formula guard (regression: 1d20+cha/int/wis crashes dice engine) ---

  it('shows loading spinner when character is null and formula is symbolic', () => {
    (useCharacter as any).mockReturnValue({ state: { character: null } });
    // Make calculateRollWithBreakdown return the raw symbolic formula (character is null path)
    (calculateRollWithBreakdown as any).mockReturnValue({
      formula: '1d20+cha',
      breakdown: ['1d20+cha'],
      totalModifier: 0,
      isProficient: false,
    });

    const request = { type: 'check' as const, formula: '1d20+cha', purpose: 'Deception check' };
    render(<DiceRollRequest request={request} onResult={mockOnManualResult} />);

    expect(screen.getByText(/loading character data/i)).toBeInTheDocument();
    expect(screen.queryByTestId('dice-roll-embed')).not.toBeInTheDocument();
  });

  it('auto-switches to manual mode when character loaded but formula remains symbolic', () => {
    // Simulate a resolution failure: calculateRollWithBreakdown returns symbolic formula
    (calculateRollWithBreakdown as any).mockReturnValue({
      formula: '1d20+cha',
      breakdown: ['1d20+cha'],
      totalModifier: 0,
      isProficient: false,
    });

    const request = { type: 'check' as const, formula: '1d20+cha', purpose: 'Charisma check' };
    render(<DiceRollRequest request={request} onResult={mockOnManualResult} />);

    // effectiveManualMode is true synchronously — forced fallback label shown
    expect(screen.getByLabelText(/roll formula could not be resolved/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /roll dice/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /back to roll/i })).not.toBeInTheDocument();
  });

  it('skill_check type without detected skill name falls back to ability check (no throw)', () => {
    (calculateRollWithBreakdown as any).mockReturnValue({
      formula: '1d20+3',
      breakdown: ['1d20', 'CHA +3'],
      totalModifier: 3,
      isProficient: false,
    });

    const request = {
      type: 'skill_check' as const,
      formula: '1d20+cha',
      purpose: 'A general charisma test',
    };
    render(<DiceRollRequest request={request} onResult={mockOnManualResult} />);

    expect(
      screen.getByRole('button', { name: /roll 1d20\+3 for A general charisma test/i }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/roll formula could not be resolved/i)).not.toBeInTheDocument();
    // Must be called with 'check' rollType (not 'skill' which would throw with no skillName)
    expect(calculateRollWithBreakdown).toHaveBeenCalledWith(
      mockCharacter,
      'check',
      'charisma',
      undefined,
    );
  });

  it('1d20+int — resolved numeric formula enables Roll d20 button', () => {
    (calculateRollWithBreakdown as any).mockReturnValue({
      formula: '1d20-1',
      breakdown: ['1d20', 'INT -1'],
      totalModifier: -1,
      isProficient: false,
    });

    const request = { type: 'check' as const, formula: '1d20+int', purpose: 'Arcana check' };
    render(<DiceRollRequest request={request} onResult={mockOnManualResult} />);

    const rollButton = screen.getByRole('button', { name: /roll 1d20-1 for Arcana check/i });
    expect(rollButton).not.toBeDisabled();
    expect(screen.getByText('1d20-1')).toBeInTheDocument();
  });

  it('1d20+wis — resolved numeric formula enables Roll d20 button', () => {
    (calculateRollWithBreakdown as any).mockReturnValue({
      formula: '1d20+2',
      breakdown: ['1d20', 'WIS +2'],
      totalModifier: 2,
      isProficient: false,
    });

    const request = { type: 'check' as const, formula: '1d20+wis', purpose: 'Perception check' };
    render(<DiceRollRequest request={request} onResult={mockOnManualResult} />);

    const rollButton = screen.getByRole('button', { name: /roll 1d20\+2 for Perception check/i });
    expect(rollButton).not.toBeDisabled();
    expect(screen.getByText('1d20+2')).toBeInTheDocument();
  });

  it('uses the ticket eyebrow and title copy per roll type (#84)', () => {
    const initiative = { type: 'initiative' as const, formula: '1d20+2', purpose: 'Initiative' };
    const { unmount } = render(
      <DiceRollRequest request={initiative} onResult={mockOnManualResult} />,
    );
    expect(screen.getByText('Initiative')).toBeInTheDocument();
    expect(screen.getByText('Roll initiative')).toBeInTheDocument();
    unmount();

    // RollRequest's union lacks 'death_save' (production passes it through a
    // cast in use-message-dice-rolls); the component still renders it via
    // ROLL_TYPE_CONFIG, which is what this test pins.
    const deathSave = {
      type: 'death_save' as any,
      formula: '1d20',
      purpose: 'Death save',
    };
    const { unmount: unmount2 } = render(
      <DiceRollRequest request={deathSave} onResult={mockOnManualResult} />,
    );
    expect(screen.getByText('Death saving throw')).toBeInTheDocument();
    expect(screen.getByText('Death save')).toBeInTheDocument();
    unmount2();

    const attack = {
      type: 'attack' as const,
      formula: '1d20+5',
      purpose: 'Longsword attack vs Sentient Glaze',
    };
    render(<DiceRollRequest request={attack} onResult={mockOnManualResult} />);
    expect(screen.getByText('Your roll')).toBeInTheDocument();
    expect(screen.getByText('Longsword attack vs Sentient Glaze')).toBeInTheDocument();
  });

  it('names the damage die on a damage prompt instead of claiming d20 (#84)', () => {
    (calculateRollWithBreakdown as any).mockReturnValue({
      formula: '2d6+3',
      breakdown: ['2d6', '+3'],
      totalModifier: 3,
      isProficient: false,
    });

    const request = { type: 'damage' as const, formula: '2d6+3', purpose: 'Weapon damage' };
    render(<DiceRollRequest request={request} onResult={mockOnManualResult} />);

    expect(screen.getByText('Roll 2d6')).toBeInTheDocument();
    expect(screen.queryByText('Roll d20')).not.toBeInTheDocument();
  });

  describe('Inspiration hint (#1491)', () => {
    const hint = 'Tap the Inspiration coin to roll with advantage (2d20, keep the higher).';
    const withInspiration = (inspiration: boolean) => {
      (useOptionalCharacter as any).mockReturnValue({
        state: { character: { ...mockCharacter, inspiration } },
      });
    };

    beforeEach(() => {
      vi.mocked(useInspirationArmed).mockReturnValue({
        armed: false,
        arm: vi.fn(),
        disarm: vi.fn(),
      });
    });

    it('shows the coin hint when the character has inspiration, the coin is not armed, and there is no advantage', () => {
      withInspiration(true);
      render(
        <DiceRollRequest request={{ ...defaultRequest, dc: 15 }} onResult={mockOnManualResult} />,
      );
      expect(screen.getByText(hint)).toBeInTheDocument();
    });

    it('hides the hint while the coin is armed', () => {
      withInspiration(true);
      vi.mocked(useInspirationArmed).mockReturnValue({
        armed: true,
        arm: vi.fn(),
        disarm: vi.fn(),
      });
      render(
        <DiceRollRequest request={{ ...defaultRequest, dc: 15 }} onResult={mockOnManualResult} />,
      );
      expect(screen.queryByText(hint)).not.toBeInTheDocument();
    });

    it('hides the hint once the roll already has advantage', () => {
      withInspiration(true);
      render(
        <DiceRollRequest request={{ ...defaultRequest, dc: 15 }} onResult={mockOnManualResult} />,
      );
      expect(screen.getByText(hint)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Enable Advantage/i }));
      expect(screen.queryByText(hint)).not.toBeInTheDocument();
    });

    it.each([
      ['1d100', false],
      ['d%', false],
      ['2d6+3', false],
      ['2d20kh1', false],
      ['1d10', false],
      ['1d20+5', true],
      ['d20', true],
    ])('#2107: a %s roll shows the d20 hint: %s', (formula, shown) => {
      withInspiration(true);
      const { unmount } = render(
        <DiceRollRequest
          request={{ ...defaultRequest, formula, dc: undefined, ac: undefined }}
          onResult={mockOnManualResult}
        />,
      );
      expect(screen.queryAllByText(hint)).toHaveLength(shown ? 1 : 0);
      unmount();
      render(
        <DiceRollRequest
          request={{ ...defaultRequest, formula, dc: 15 }}
          onResult={mockOnManualResult}
        />,
      );
      expect(screen.queryAllByText(hint)).toHaveLength(shown ? 1 : 0);
    });

    it('hides the hint without inspiration', () => {
      withInspiration(false);
      render(
        <DiceRollRequest request={{ ...defaultRequest, dc: 15 }} onResult={mockOnManualResult} />,
      );
      expect(screen.queryByText(hint)).not.toBeInTheDocument();
    });
  });
});

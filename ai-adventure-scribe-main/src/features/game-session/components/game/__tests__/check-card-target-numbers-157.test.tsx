/**
 * #157: the player's check lines that carry no card math (a narrative check, a lethal act, a
 * concentration save, a hide) follow "Show target numbers".
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { hideCheckTargetNumbers } from '../../../../../../shared/show-target-numbers';
import { EngineResultCardView } from '../EngineResultCardView';

import type { EngineResultCard } from '@/services/combat/engine-result-card';
import type { ChatMessage } from '@/types/game';

import { combatLogLines } from '@/utils/combat-log-lines';

const checkCard: EngineResultCard = {
  kind: 'check',
  side: 'party',
  line: 'Athletics check: 17 vs DC 15, SUCCESS',
  title: 'Athletics check',
  detail: '17 vs DC 15',
};

describe('check card without math (#157)', () => {
  it('keeps the DC with target numbers on', () => {
    render(<EngineResultCardView card={checkCard} showTargetNumbers />);
    expect(screen.getByTestId('engine-card-sentence').textContent).toBe(checkCard.line);
    expect(screen.getByText('17 vs DC 15')).toBeTruthy();
  });

  it('drops the DC with target numbers off', () => {
    const { container } = render(
      <EngineResultCardView card={checkCard} showTargetNumbers={false} />,
    );
    expect(screen.getByTestId('engine-card-sentence').textContent).toBe(
      'Athletics check: 17, SUCCESS',
    );
    expect(screen.getByText('17')).toBeTruthy();
    expect(container.textContent).not.toContain('DC');
  });
});

describe('hideCheckTargetNumbers (#157)', () => {
  it('leaves no space before a bracket', () => {
    expect(
      hideCheckTargetNumbers('Mira maintains concentration on Bless (CON save 14 vs DC 10).'),
    ).toBe('Mira maintains concentration on Bless (CON save 14).');
  });

  it('drops a passive Perception target', () => {
    expect(hideCheckTargetNumbers('Hide: 16 (nat 14+2) vs passive Perception 13 — success')).toBe(
      'Hide: 16 (nat 14+2) — success',
    );
  });
});

describe('tracker log (#157)', () => {
  const messages = [
    {
      id: 'm1',
      sender: 'system',
      text: '⚙️ Engine: Hide: 16 (nat 14+2) vs passive Perception 13 — success',
    } as ChatMessage,
  ];

  it('follows the setting for a passive Perception line', () => {
    expect(combatLogLines(messages, 20, true)[0]).toContain('vs passive Perception 13');
    expect(combatLogLines(messages, 20, false)[0]).not.toContain('passive Perception');
  });
});

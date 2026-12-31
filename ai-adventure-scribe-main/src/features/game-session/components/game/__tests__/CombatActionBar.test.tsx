// Fixtures follow the producer shape from getLegalCombatActions
// (ai-adventure-scribe-main/server-bun/src/services/combat/combat-intent-service.ts)
// and buildCombatWeaponOptions (server-bun/src/services/combat/combat-weapon-options.ts).
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { LEGAL_ACTION_TYPES } from '../../../../../../shared/combat-legal-action-types';
import { CombatActionBar, LEGAL_ACTION_PLACEMENT, NARRATED_CAST_REASON } from '../CombatActionBar';

import type { LegalAction } from '@/features/game-session/hooks/use-combat-legal-actions';

const moveAction: LegalAction = { type: 'move', label: 'Move (30 ft remaining)', x: 3, y: 4 };
const attackAction: LegalAction = {
  type: 'attack',
  label: 'Attack with Longsword',
  weaponId: 'longsword',
  targetIds: ['goblin-1'],
};
// #1362: the Smite chip the server emits beside the plain attack for the same weapon and target.
const smiteAction: LegalAction = {
  type: 'divine_smite',
  label: 'Attack with Longsword and Divine Smite 2d8 (level 1 slot)',
  weaponId: 'longsword',
  targetIds: ['goblin-1'],
  slotLevel: 1,
  smiteDice: 2,
};
const dashAction: LegalAction = { type: 'dash', label: 'Dash' };
const dodgeAction: LegalAction = { type: 'dodge', label: 'Dodge' };
const disengageAction: LegalAction = { type: 'disengage', label: 'Disengage' };
const spellAction: LegalAction = {
  type: 'spell',
  label: 'Cast Fire Bolt',
  spellId: 'fire-bolt',
  targetIds: ['goblin-1'],
};
const endTurnAction: LegalAction = { type: 'end_turn', label: 'End turn' };
const secondWindAction: LegalAction = { type: 'second_wind', label: 'Second Wind' };
const actionSurgeAction: LegalAction = { type: 'action_surge', label: 'Action Surge' };
// Labels as getLegalCombatActions builds them: `Flee (N attacks)` when foes are adjacent.
const fleeAction: LegalAction = { type: 'flee', label: 'Flee (2 attacks)' };
const yieldAction: LegalAction = { type: 'yield', label: 'Yield' };
// Label as getLegalCombatActions builds it: `Use {name}` per healing consumable (#1147).
const useItemAction: LegalAction = {
  type: 'use_item',
  label: 'Use Potion of Healing',
  itemId: 'potion-1',
};

const nameOf = (id: string): string =>
  id === 'goblin-1' ? 'Goblin' : id === 'goblin-2' ? 'Goblin 2' : id;

const defaultProps = {
  actions: [
    moveAction,
    attackAction,
    dashAction,
    dodgeAction,
    disengageAction,
    spellAction,
    secondWindAction,
    actionSurgeAction,
    fleeAction,
    yieldAction,
    endTurnAction,
  ],
  enabled: true,
  hasSpells: true,
  nameOf,
  attackSub: 'Longsword · +5',
  moveSub: '30 ft',
  canMove: true,
  spellInfo: () => ({ range: '120 feet', timing: 'action' as const }),
  onAction: vi.fn(),
  onMove: vi.fn(),
};

it('shows the Raging indicator on the action bar only while marked', () => {
  const { rerender } = render(<CombatActionBar {...defaultProps} raging />);
  expect(screen.getByText('Raging')).toBeInTheDocument();
  rerender(<CombatActionBar {...defaultProps} />);
  expect(screen.queryByText('Raging')).not.toBeInTheDocument();
});

describe('CombatActionBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('your turn', async () => {
    const onAction = vi.fn();
    const onMove = vi.fn();
    render(<CombatActionBar {...defaultProps} onAction={onAction} onMove={onMove} />);
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    const buttons = within(toolbar).getAllByRole('button');
    expect(buttons[0]).toHaveTextContent(/^Attack/);
    expect(buttons[1]).toHaveTextContent(/^Cast/);
    expect(buttons[2]).toHaveTextContent(/^Move/);
    expect(buttons[3]).toHaveTextContent(/^Dodge/);
    // #1143: Use item is gone (no engine item intent); More holds the other legal actions.
    expect(buttons[4]).toHaveTextContent(/^More/);
    expect(buttons[5]).toHaveTextContent(/^End turn/);
    buttons.forEach((b) => expect(b).not.toBeDisabled());

    const user = userEvent.setup();
    await user.click(within(toolbar).getByRole('button', { name: /^Attack/ }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith(attackAction);

    await user.click(within(toolbar).getByRole('button', { name: /^Dodge/ }));
    expect(onAction).toHaveBeenCalledWith(dodgeAction);

    await user.click(within(toolbar).getByRole('button', { name: /^End turn/ }));
    expect(onAction).toHaveBeenCalledWith(endTurnAction);

    await user.click(within(toolbar).getByRole('button', { name: /^Move/ }));
    expect(onMove).toHaveBeenCalled();
  });

  it('completes an attack, movement, and end-turn sequence with keyboard-only activation', async () => {
    const onAction = vi.fn();
    const onMove = vi.fn();
    render(
      <CombatActionBar
        {...defaultProps}
        actions={[attackAction, moveAction, endTurnAction]}
        onAction={onAction}
        onMove={onMove}
      />,
    );

    const user = userEvent.setup();
    await user.tab();
    await user.keyboard('{Enter}');
    await user.tab();
    await user.keyboard('{Enter}');
    await user.tab();
    await user.keyboard('{Enter}');

    expect(onAction).toHaveBeenNthCalledWith(1, attackAction);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenNthCalledWith(2, endTurnAction);
  });

  it('action used', () => {
    render(<CombatActionBar {...defaultProps} actions={[moveAction, endTurnAction]} />);
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    const attackBtn = within(toolbar).getByRole('button', { name: /^Attack/ });
    const castBtn = within(toolbar).getByRole('button', { name: /^Cast/ });
    expect(attackBtn).toBeDisabled();
    expect(castBtn).toBeDisabled();
    expect(attackBtn).toHaveClass('opacity-45');
    expect(castBtn).toHaveClass('opacity-45');
    expect(within(toolbar).getByRole('button', { name: /^Move/ })).not.toBeDisabled();
    expect(within(toolbar).getByRole('button', { name: /^End turn/ })).not.toBeDisabled();
  });

  it('enemy turn', () => {
    render(<CombatActionBar {...defaultProps} enabled={false} />);
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    within(toolbar)
      .getAllByRole('button')
      .forEach((b) => expect(b).toBeDisabled());
  });

  it('no spells', () => {
    render(<CombatActionBar {...defaultProps} hasSpells={false} />);
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    expect(within(toolbar).queryByRole('button', { name: /^Cast/ })).toBeNull();
  });

  it('no items', () => {
    // #1143: there is no Use item control at all until the engine has an item intent.
    render(<CombatActionBar {...defaultProps} />);
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    expect(within(toolbar).queryByRole('button', { name: 'Use item' })).toBeNull();
    expect(screen.queryByText(/Use item/)).toBeNull();
  });

  it('More menu: dash, disengage, second wind, action surge, flee and yield, in server order', async () => {
    const onAction = vi.fn();
    render(<CombatActionBar {...defaultProps} onAction={onAction} />);
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    const user = userEvent.setup();
    await user.click(within(toolbar).getByRole('button', { name: /^More/ }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
      'Dash',
      'Disengage',
      'Second Wind',
      'Action Surge',
      'Flee (2 attacks)',
      'Yield',
    ]);
    await user.click(screen.getByRole('menuitem', { name: 'Flee (2 attacks)' }));
    await user.click(screen.getByRole('button', { name: 'Flee anyway' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith(fleeAction);

    await user.click(within(toolbar).getByRole('button', { name: /^More/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Yield' }));
    expect(onAction).toHaveBeenLastCalledWith(yieldAction);
  });

  it('selecting a flee with label Flee (no attacker) calls onAction immediately with no confirm group', async () => {
    const onAction = vi.fn();
    const noProvokerFlee: LegalAction = { type: 'flee', label: 'Flee' };
    render(
      <CombatActionBar
        {...defaultProps}
        actions={[...defaultProps.actions.filter((a) => a.type !== 'flee'), noProvokerFlee]}
        onAction={onAction}
      />,
    );
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    const user = userEvent.setup();
    await user.click(within(toolbar).getByRole('button', { name: /^More/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Flee' }));
    expect(onAction).toHaveBeenCalledWith(noProvokerFlee);
    expect(screen.queryByRole('group', { name: 'Confirm flee' })).toBeNull();
  });

  it('More is disabled off-turn and absent when the server offers none of its actions', () => {
    const { unmount } = render(<CombatActionBar {...defaultProps} enabled={false} />);
    expect(screen.getByRole('button', { name: /^More/ })).toBeDisabled();
    unmount();
    render(<CombatActionBar {...defaultProps} actions={[attackAction, endTurnAction]} />);
    expect(screen.queryByRole('button', { name: /^More/ })).toBeNull();
  });

  it('two targets', async () => {
    const onAction = vi.fn();
    const twoTargetAttack: LegalAction = { ...attackAction, targetIds: ['goblin-1', 'goblin-2'] };
    const actions = [
      moveAction,
      twoTargetAttack,
      dashAction,
      dodgeAction,
      disengageAction,
      spellAction,
      endTurnAction,
    ];
    render(<CombatActionBar {...defaultProps} actions={actions} onAction={onAction} />);
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    const chevron = within(toolbar).getByRole('button', { name: 'Other weapons and targets' });
    expect(chevron).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(chevron);
    expect(
      screen.getByRole('menuitem', { name: 'Attack with Longsword → Goblin' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: 'Attack with Longsword → Goblin 2' }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: 'Attack with Longsword → Goblin 2' }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'attack',
        label: 'Attack with Longsword',
        weaponId: 'longsword',
        targetIds: ['goblin-2'],
      }),
    );
  });

  it('Cast menu', async () => {
    const onAction = vi.fn();
    render(<CombatActionBar {...defaultProps} onAction={onAction} />);
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    const user = userEvent.setup();
    await user.click(within(toolbar).getByRole('button', { name: /^Cast/ }));
    const item = (await screen.findAllByRole('menuitem')).find((mi) =>
      mi.textContent?.includes('Cast Fire Bolt → Goblin'),
    )!;
    expect(item).toHaveTextContent('120 feet · action');
    await user.click(item);
    expect(onAction).toHaveBeenCalledWith(spellAction);
    expect(item).not.toBeDisabled();
  });

  it('Cast menu names the slot a leveled spell spends (#1206)', async () => {
    const onAction = vi.fn();
    // As getLegalCombatActions builds it with no 1st-level slot left and 2nd-level slots remaining.
    const upcast: LegalAction = {
      type: 'spell',
      label: 'Cast Burning Hands (2nd-level slot)',
      spellId: 'burning-hands',
      slotLevel: 2,
    };
    render(
      <CombatActionBar
        {...defaultProps}
        actions={[upcast, endTurnAction]}
        spellInfo={() => ({ range: 'Self (15-foot cone)', timing: 'action' as const })}
        onAction={onAction}
      />,
    );
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    const user = userEvent.setup();
    await user.click(within(toolbar).getByRole('button', { name: /^Cast/ }));
    const item = (await screen.findAllByRole('menuitem')).find((mi) =>
      mi.textContent?.includes('Cast Burning Hands (2nd-level slot)'),
    )!;
    expect(item).toHaveTextContent('Self (15-foot cone) · action · 2nd-level slot');
    await user.click(item);
    expect(onAction).toHaveBeenCalledWith(upcast);
  });

  it('a bard whose spells the engine does not resolve still opens Cast, greyed', async () => {
    const onAction = vi.fn();
    const withoutSpells = defaultProps.actions.filter((action) => action.type !== 'spell');
    render(
      <CombatActionBar
        {...defaultProps}
        actions={[
          ...withoutSpells,
          {
            type: 'spell',
            label: 'Blindness/Deafness',
            spellId: 'blindness-deafness',
            narrated: true,
          },
          { type: 'spell', label: 'Bane', spellId: 'bane', narrated: true },
          {
            type: 'spell',
            label: 'Charm Person',
            spellId: 'charm-person',
            narrated: true,
            refusal: 'It has no rule in a fight yet.',
          },
        ]}
        onAction={onAction}
      />,
    );
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    const cast = within(toolbar).getByRole('button', { name: /^Cast/ });
    expect(cast).not.toBeDisabled();
    const user = userEvent.setup();
    await user.click(cast);
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      `Blindness/Deafness${NARRATED_CAST_REASON}`,
      `Bane${NARRATED_CAST_REASON}`,
      // The chat refuses this one too (#2271).
      'Charm PersonIt has no rule in a fight yet.',
    ]);
    items.forEach((item) => expect(item).toHaveAttribute('aria-disabled', 'true'));
    expect(onAction).not.toHaveBeenCalled();
  });

  it('classes', () => {
    render(<CombatActionBar {...defaultProps} />);
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    expect(toolbar).toHaveClass('flex', 'flex-wrap', 'gap-2', 'items-center');
    const attackBtn = within(toolbar).getByRole('button', { name: /^Attack/ });
    expect(attackBtn).toHaveClass(
      'border-infinite-gold',
      'text-infinite-gold',
      'bg-infinite-gold/10',
      'min-h-11',
    );
    within(toolbar)
      .getAllByRole('button')
      .forEach((btn) => {
        if (btn.getAttribute('aria-label') === 'Other weapons and targets') return;
        expect(btn).toHaveClass('min-h-11');
        expect(btn).toHaveClass('max-[699px]:flex-1');
        expect(btn).toHaveClass('max-[699px]:basis-[calc(33%-8px)]');
      });
    expect(within(toolbar).getByRole('button', { name: /^End turn/ })).toHaveClass(
      'min-[700px]:ml-auto',
    );
    expect(screen.getByText('Longsword · +5')).toHaveClass(
      'text-xs',
      'text-muted-foreground',
      'max-[699px]:hidden',
    );
    expect(screen.getByText('30 ft')).toHaveClass(
      'text-xs',
      'text-muted-foreground',
      'max-[699px]:hidden',
    );
  });

  it('More menu: unknown engine action asks an old tab to reload without sending chat', async () => {
    const unknownAction = { type: 'teleport', label: 'Teleport' } as unknown as LegalAction;
    const onAction = vi.fn();
    render(
      <CombatActionBar
        {...defaultProps}
        actions={[unknownAction, endTurnAction]}
        onAction={onAction}
      />,
    );
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    const user = userEvent.setup();
    await user.click(within(toolbar).getByRole('button', { name: /^More/ }));
    const item = await screen.findByRole('menuitem', { name: 'Reload to use this' });
    expect(item).toHaveTextContent('Reload to use this');
    expect(item).toHaveAttribute('aria-disabled', 'true');
    await user.click(item);
    expect(onAction).not.toHaveBeenCalled();
  });

  it('lists a Divine Smite chip beside the plain attack, and the plain attack stays the primary (#1362)', async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    render(
      <CombatActionBar
        {...defaultProps}
        actions={[attackAction, smiteAction]}
        onAction={onAction}
        onMove={vi.fn()}
      />,
    );
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });

    await user.click(within(toolbar).getByRole('button', { name: /^Attack/ }));
    expect(onAction).toHaveBeenLastCalledWith(attackAction);

    await user.click(within(toolbar).getByRole('button', { name: 'Other weapons and targets' }));
    // The item reads "<label> → <target name>", so match the label as a prefix.
    const smiteItem = await screen.findByRole('menuitem', {
      name: /^Attack with Longsword and Divine Smite 2d8 \(level 1 slot\)/,
    });
    await user.click(smiteItem);
    expect(onAction).toHaveBeenLastCalledWith(smiteAction);
  });

  describe('legal-action coverage (#1143)', () => {
    // The server exports the list of legal action types it can return; every one must be placed.
    const serverLegalActionTypes = (): string[] => [...LEGAL_ACTION_TYPES].sort();

    it('places every action type the server can return', () => {
      const types = serverLegalActionTypes();
      expect(types).toEqual(
        expect.arrayContaining([
          'attack',
          'spell',
          'dash',
          'flee',
          'yield',
          'end_turn',
          'use_item',
        ]),
      );
      for (const type of types) expect(Object.keys(LEGAL_ACTION_PLACEMENT)).toContain(type);
    });

    it('renders a working control for every placed type, and none for a hidden one', async () => {
      const oneOfEach: Record<string, LegalAction> = {
        attack: attackAction,
        spell: spellAction,
        move: moveAction,
        dodge: dodgeAction,
        end_turn: endTurnAction,
        dash: dashAction,
        disengage: disengageAction,
        // #1635: a Cunning Action chip is a bonus action; it rides the More menu with the others.
        cunning_action: { type: 'cunning_action', label: 'Hide (Cunning Action)', mode: 'hide' },
        // #1635: a check chip rides the More menu.
        check: {
          type: 'check',
          checkKind: 'grapple',
          label: 'Grapple Goblin',
          targetId: 'goblin-1',
          checkModifier: 5,
        },
        second_wind: secondWindAction,
        action_surge: actionSurgeAction,
        divine_sense: { type: 'divine_sense', label: 'Divine Sense' },
        lay_on_hands: { type: 'lay_on_hands', label: 'Lay on Hands', targetId: 'ally', amount: 5 },
        divine_smite: smiteAction,
        // #1233: Flexible Casting rides the More menu, like the other bonus-action options.
        metamagic: {
          type: 'metamagic',
          label: 'Quickened Spell (2 sorcery points)',
          option: 'quickened',
          pointsCost: 2,
          castingTime: 'bonus action',
        },
        flexible_casting: {
          type: 'flexible_casting',
          label: 'Convert a 1st-level slot into 1 sorcery point',
          direction: 'convert',
          slotLevel: 1,
          pointsGained: 1,
        },
        // #1414: the Inspiration chip arms advantage; it rides the More menu.
        inspiration: {
          type: 'inspiration',
          label: 'Spend Inspiration — advantage on your next roll',
        },
        flee: fleeAction,
        yield: yieldAction,
        use_item: useItemAction,
        death_save: { type: 'death_save', label: 'Death saving throw' },
        // #1638: Rage, a Barbarian's bonus action, rides the More menu.
        rage: { type: 'rage', label: 'Rage' },
        // #1639: the off-hand attack, a bonus action, rides the More menu.
        reckless_attack: {
          type: 'reckless_attack',
          label: 'Reckless Attack with Longsword',
          weaponId: 'longsword',
          targetIds: ['orc-1'],
        },
        off_hand_attack: {
          type: 'off_hand_attack',
          label: 'Off-hand attack with Dagger (bonus action)',
          weaponId: 'dagger',
          targetIds: ['orc-1'],
        },
      };
      expect(Object.keys(oneOfEach).sort()).toEqual(Object.keys(LEGAL_ACTION_PLACEMENT).sort());
      const user = userEvent.setup();
      for (const [type, placement] of Object.entries(LEGAL_ACTION_PLACEMENT)) {
        const action = oneOfEach[type];
        const onAction = vi.fn();
        const onMove = vi.fn();
        const { unmount } = render(
          <CombatActionBar
            {...defaultProps}
            actions={[action]}
            onAction={onAction}
            onMove={onMove}
          />,
        );
        const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
        if (placement === 'button') {
          const name = {
            attack: /^Attack/,
            divine_smite: /^Attack/,
            dodge: /^Dodge/,
            end_turn: /^End turn/,
          }[type]!;
          await user.click(within(toolbar).getByRole('button', { name }));
          expect(onAction).toHaveBeenCalledWith(action);
        } else if (placement === 'cast' || placement === 'more') {
          await user.click(
            within(toolbar).getByRole('button', { name: placement === 'cast' ? /^Cast/ : /^More/ }),
          );
          const item = (await screen.findAllByRole('menuitem')).find((menuItem) =>
            menuItem.textContent?.startsWith(action.label),
          )!;
          await user.click(item);
          if (action.type === 'flee' && /Flee \(.+? attacks\)/.test(action.label)) {
            await user.click(screen.getByRole('button', { name: 'Flee anyway' }));
          }
          expect(onAction).toHaveBeenCalledWith(action);
        } else if (placement === 'move') {
          await user.click(within(toolbar).getByRole('button', { name: /^Move/ }));
          expect(onMove).toHaveBeenCalled();
        } else {
          expect(screen.queryByText(action.label)).toBeNull();
          expect(within(toolbar).queryByRole('button', { name: /^More/ })).toBeNull();
        }
        unmount();
      }
    });
  });
});

/**
 * #1670: Lay on Hands heal in More has a stepper. It opens at the engine's default, moves between
 * 1 and the engine's cap, and sends the chosen amount on Heal.
 */
describe('More menu: Lay on Hands amount stepper (#1670)', () => {
  // The engine's chip: 10 missing HP, a pool of 15, so the default and the cap are both 10.
  const healChip: LegalAction = {
    type: 'lay_on_hands',
    targetId: 'pc-1',
    amount: 10,
    maxAmount: 10,
    label: 'Lay on Hands — heal yourself 10 HP',
  };

  it('opens at the engine default and sends the stepped amount on Heal', async () => {
    const onAction = vi.fn();
    render(
      <CombatActionBar {...defaultProps} onAction={onAction} actions={[healChip, endTurnAction]} />,
    );
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    const user = userEvent.setup();
    await user.click(within(toolbar).getByRole('button', { name: /^More/ }));

    expect(await screen.findByText('Points to spend: 10 of up to 10')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'More points (+1)' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );

    await user.click(screen.getByRole('menuitem', { name: 'Fewer points (-1)' }));
    await user.click(screen.getByRole('menuitem', { name: 'Fewer points (-1)' }));
    expect(screen.getByText('Points to spend: 8 of up to 10')).toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: 'Lay on Hands — heal yourself 8 HP' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith({ ...healChip, amount: 8 });
  });

  it('never goes below 1 or above the engine cap', async () => {
    const onAction = vi.fn();
    const oneChip: LegalAction = { ...healChip, amount: 2, maxAmount: 2 };
    render(
      <CombatActionBar {...defaultProps} onAction={onAction} actions={[oneChip, endTurnAction]} />,
    );
    const toolbar = screen.getByRole('toolbar', { name: 'Your actions' });
    const user = userEvent.setup();
    await user.click(within(toolbar).getByRole('button', { name: /^More/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Fewer points (-1)' }));
    await user.click(screen.getByRole('menuitem', { name: 'Fewer points (-1)' }));
    expect(screen.getByRole('menuitem', { name: 'Fewer points (-1)' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByText('Points to spend: 1 of up to 2')).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Lay on Hands — heal yourself 1 HP' }));
    expect(onAction).toHaveBeenLastCalledWith({ ...oneChip, amount: 1 });
  });
});

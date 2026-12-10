import React from 'react';

import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

interface SettingSwitchProps {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/** Track and knob. Off is navy with a cool thumb. On is brass with a gold thumb. */
export const SETTING_SWITCH_LOOK = {
  trackOff: '#1c2742',
  trackOn: '#8a6a30',
  knobOff: '#d7deee',
  knobOn: '#f3deb0',
  help: '#aab3cc',
} as const;

/**
 * One on/off row. The switch is 44 px tall so the whole row is a usable tap target.
 * Colours are inline so an off switch cannot inherit the gold "on" track or thumb.
 * The description is one line and is the switch's accessible description.
 */
export const SettingSwitch: React.FC<SettingSwitchProps> = ({
  id,
  label,
  description,
  checked,
  onChange,
}) => (
  <div className="flex items-start justify-between gap-4 rounded-lg border border-border bg-card p-4 min-h-11 [body.ir-table-look_&]:!min-h-[60px]">
    <div className="flex-1 space-y-1">
      <Label
        htmlFor={id}
        className="cursor-pointer text-base font-medium [body.ir-table-look_&]:font-bold"
      >
        {label}
      </Label>
      <p
        id={`${id}-help`}
        className="text-sm leading-relaxed"
        style={{ color: SETTING_SWITCH_LOOK.help }}
      >
        {description}
      </p>
    </div>
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-describedby={`${id}-help`}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-8 w-14 flex-shrink-0 items-center rounded-full transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
        '[body.ir-table-look_&]:!h-[26px] [body.ir-table-look_&]:!w-[46px]',
      )}
      style={{
        backgroundColor: checked ? SETTING_SWITCH_LOOK.trackOn : SETTING_SWITCH_LOOK.trackOff,
      }}
    >
      <span
        className={cn(
          'inline-block h-6 w-6 transform rounded-full shadow-lg transition-transform',
          checked ? 'translate-x-7' : 'translate-x-1',
          '[body.ir-table-look_&]:!h-5 [body.ir-table-look_&]:!w-5',
          checked
            ? '[body.ir-table-look_&]:!translate-x-[23px]'
            : '[body.ir-table-look_&]:!translate-x-[3px]',
        )}
        style={{
          backgroundColor: checked ? SETTING_SWITCH_LOOK.knobOn : SETTING_SWITCH_LOOK.knobOff,
        }}
      />
    </button>
  </div>
);

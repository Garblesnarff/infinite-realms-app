import { useEffect, useState } from 'react';

import {
  DEFAULT_TABLE_SETTINGS,
  readTableSettings,
  writeTableSettings,
  type TableSettings,
} from './table-settings';

import { useOptionalAuth } from '@/contexts/AuthContext';
import { setNarrationSpeedUser } from '@/services/voice/narration-speed';

/** Settings for the signed-in user. Without a user, the defaults apply and nothing is saved. */
export const useTableSettings = (): {
  settings: TableSettings;
  updateSettings: (patch: Partial<TableSettings>) => void;
} => {
  const userId = useOptionalAuth()?.user?.id ?? null;
  // Play can start in this same turn, before the effect below runs.
  setNarrationSpeedUser(userId);
  const [settings, setSettings] = useState<TableSettings>(() =>
    userId ? readTableSettings(userId) : { ...DEFAULT_TABLE_SETTINGS },
  );

  useEffect(() => {
    setNarrationSpeedUser(userId);
    const sync = (): void => {
      setSettings(userId ? readTableSettings(userId) : { ...DEFAULT_TABLE_SETTINGS });
    };
    sync();
    window.addEventListener('ir-table-settings', sync);
    return () => window.removeEventListener('ir-table-settings', sync);
  }, [userId]);

  const updateSettings = (patch: Partial<TableSettings>): void => {
    const next = { ...settings, ...patch };
    setSettings(next);
    if (userId) writeTableSettings(userId, next);
  };

  return { settings, updateSettings };
};

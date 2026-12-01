import { beforeEach, describe, expect, it } from 'vitest';

import { tableSettingsKey, writeTableSettings, readTableSettings } from '../table-settings';
import { readVoiceRate } from '../voice-preferences';

import { setNarrationSpeedUser } from '@/services/voice/narration-speed';

describe('readVoiceRate', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setNarrationSpeedUser(null);
  });

  it('plays at normal speed when nobody is signed in', () => {
    expect(readVoiceRate()).toBe(1);
  });

  it('reads the Table setting for the signed-in user', () => {
    const settings = readTableSettings('user-a');
    writeTableSettings('user-a', { ...settings, narrationSpeed: 1.25 });
    setNarrationSpeedUser('user-a');
    expect(readVoiceRate()).toBe(1.25);
    expect(window.localStorage.getItem(tableSettingsKey('user-a'))).toContain('1.25');
  });

  it('maps a stored 1.5 to the nearest offered speed, 1.25', () => {
    window.localStorage.setItem(
      tableSettingsKey('user-a'),
      JSON.stringify({ narrationSpeed: 1.5 }),
    );
    setNarrationSpeedUser('user-a');
    expect(readVoiceRate()).toBe(1.25);
  });

  it('plays at normal speed when the stored speed is not a number', () => {
    window.localStorage.setItem(
      tableSettingsKey('user-a'),
      JSON.stringify({ narrationSpeed: 'fast' }),
    );
    setNarrationSpeedUser('user-a');
    expect(readVoiceRate()).toBe(1);
  });
});

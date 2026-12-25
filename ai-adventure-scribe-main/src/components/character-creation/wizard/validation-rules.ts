import { checkHeroName } from '../../../../shared/hero-name';

/** #2327: the name rule of the premade heroes (shared/hero-name.ts). Here a name is required. */
export function getCharacterNameError(name: string): string | null {
  if (!name || name.trim().length === 0) {
    return 'Character name is required';
  }
  const check = checkHeroName(name, '');
  return check.ok ? null : check.message;
}

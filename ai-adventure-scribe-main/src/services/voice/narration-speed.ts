import { readTableSettings } from '@/features/settings/table-settings';

/**
 * The signed-in user whose Table settings hold narration speed.
 * The settings hook reports this. Audio reads that one stored speed.
 */
let activeUserId: string | null = null;

export function setNarrationSpeedUser(userId: string | null): void {
  activeUserId = userId;
}

/** The narration speed Table settings stored for the signed-in user. 1 when nobody is signed in. */
export function readNarrationSpeed(): number {
  if (!activeUserId) return 1;
  return readTableSettings(activeUserId).narrationSpeed;
}

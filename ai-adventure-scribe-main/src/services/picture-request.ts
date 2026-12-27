/**
 * #2373: one press for a picture. Every way that the page asks for one goes through here: the
 * portrait, the design sheet, the card background, the campaign picture and the scene.
 *
 * One press is at most two calls. The second call is made only when the server says that the first
 * one failed and was not counted: with a lost connection the picture can still come and be counted,
 * and then a second call would use up a second one.
 */
import { PICTURES_A_DAY } from '../../shared/plan-features';

import { ApiClientError } from '@/infrastructure/api/rest-client';
import logger from '@/lib/logger';

const RETRY_WAIT_MS = 1000;

/** What to tell the player beside the button, and whether another press can work today. */
export interface PictureTrouble {
  text: string;
  canRetry: boolean;
}

/** The first words of each message after which another press cannot work. */
export const NO_MORE_PICTURES = {
  today: 'You have used all your pictures for today.',
  failures: 'The picture service did not work too many times today.',
  session: 'This session has used all of its scene images.',
} as const;

/** The story hands only the words on to its message, so the words say if a retry can work. */
export const canRetryAfter = (text: string): boolean =>
  !Object.values(NO_MORE_PICTURES).some((words) => text.startsWith(words));

/** This press did not use up a picture: the server says so, or it refused the call at the door. */
const wasNotCounted = (error: unknown): boolean =>
  error instanceof ApiClientError &&
  (error.counted === false || (error.status >= 400 && error.status < 500));

/** The daily limits: of pictures (402), and of calls that brought none (429). */
const isDayOver = (error: unknown): boolean =>
  error instanceof ApiClientError &&
  (error.status === 402 || (error.status === 429 && error.counted === false));

export async function requestPicture(ask: () => Promise<string>): Promise<string> {
  try {
    return await ask();
  } catch (error) {
    const failedAndGivenBack =
      error instanceof ApiClientError && error.status >= 500 && error.counted === false;
    if (!failedAndGivenBack) throw error;
    logger.warn('[Picture] The first call brought no picture; one more', error);
    await new Promise((resolve) => setTimeout(resolve, RETRY_WAIT_MS));
    return ask();
  }
}

/** The limits start again at midnight UTC; the player sees the local time. */
const nextDayClock = (now: Date): string =>
  new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
  ).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function pictureTrouble(error: unknown, now = new Date()): PictureTrouble {
  if (isDayOver(error)) {
    const clock = nextDayClock(now);
    return (error as ApiClientError).status === 402
      ? {
          text: `${NO_MORE_PICTURES.today} You get new ones at ${clock}.${
            (error as ApiClientError).plan === 'free'
              ? ` Legend has ${PICTURES_A_DAY.pro} a day.`
              : ''
          }`,
          canRetry: false,
        }
      : {
          text: `${NO_MORE_PICTURES.failures} Nothing was counted. You can try again after ${clock}.`,
          canRetry: false,
        };
  }
  if (error instanceof ApiClientError && error.status === 429) {
    return {
      text: 'That was too fast. Nothing was counted. Wait a minute, then try again.',
      canRetry: true,
    };
  }
  if (wasNotCounted(error)) {
    return { text: 'No picture this time. Nothing was counted.', canRetry: true };
  }
  return {
    text: 'No picture came. We do not know if it counts as one of your pictures today.',
    canRetry: true,
  };
}

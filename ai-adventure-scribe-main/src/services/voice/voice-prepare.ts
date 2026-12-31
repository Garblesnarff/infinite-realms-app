/**
 * Listen prepare limits and messages (#1348).
 *
 * A Listen click that takes longer than VOICE_PREPARE_TIMEOUT_MS to prepare is
 * cancelled and shows VOICE_PREPARE_TIMEOUT_MESSAGE with Try again. The server
 * proxy gives up on its own upstream call after 120 s, so without this bound a
 * player waits minutes for nothing.
 */

/** How long one segment may take to prepare before the Listen is cancelled. */
export const VOICE_PREPARE_TIMEOUT_MS = 60_000;
export const PREMIUM_FIRST_BYTE_TIMEOUT_MS = 10_000;
export const STANDARD_FALLBACK_PREPARE_TIMEOUT_MS = 10_000;
/**
 * #1941: the fallbacks share one budget. A dead premium voice (10 s), then a dead standard voice
 * and a dead browser voice (5 s each) end after 20 s; with no browser voice to try, the standard
 * voice has the 10 s for itself. After the first time limit in a Listen no later line waits again.
 */
export const VOICE_START_TIMEOUT_MS = 5_000;
/** How long the server may take to say who speaks each line. */
export const VOICE_CAST_TIMEOUT_MS = 20_000;

export const STANDARD_FALLBACK_INLINE =
  'Premium voice is not available right now. Playing the standard voice.';
const PREMIUM_MINUTES_USED = 'Your premium voice minutes for this month are used up.';
export const PREMIUM_MINUTES_USED_INLINE = `${PREMIUM_MINUTES_USED} Playing the standard voice.`;

export const VOICE_PREPARE_TIMEOUT_MESSAGE = 'Voice took too long to prepare';
/** #1941: a Listen with nothing to play. These are the sentences the player reads. */
export const VOICES_MUTED_MESSAGE = 'All voices in this message are muted.';
export const OWN_WORDS_MESSAGE = 'This message holds only your own words.';
export const NOTHING_TO_READ_MESSAGE = 'There is nothing to read aloud in this message.';
export const PART_NOT_READ_MESSAGE = 'Part of this message could not be read aloud.';

/** Toast title, announced once per page load, when a clip comes from Standard instead of premium. */
export const STANDARD_FALLBACK_NOTICE_TITLE = 'Using the standard voice';

/** Toast text for the same notice (#1923). */
export const STANDARD_FALLBACK_NOTICE_DESCRIPTION =
  'Premium voice is not available right now. Using the standard voice.';

/** One-time note for a proxy `code`. Any other failure keeps the sentence above. */
export function standardFallbackNotice(code: string | undefined, minutesUsed = false): string {
  if (minutesUsed) return `${PREMIUM_MINUTES_USED} Using the standard voice.`;
  if (code === 'voice_not_found') {
    return 'The premium voice for this narrator is not available. Using the standard voice.';
  }
  if (code === 'provider_rejected') {
    return 'Premium voice turned this line down. Using the standard voice.';
  }
  return STANDARD_FALLBACK_NOTICE_DESCRIPTION;
}

/** Segment error when the Standard voice is wanted but the AI-voice download is not accepted (#1923). */
export const STANDARD_VOICE_CONSENT_MESSAGE = 'Standard voice needs the AI voice notice accepted';

export const STANDARD_VOICE_CONSENT_NOTICE_DESCRIPTION =
  'Premium voice is not available right now. Accept the AI voice notice to use the standard voice.';
export const MINUTES_USED_CONSENT_NOTICE_DESCRIPTION = `${PREMIUM_MINUTES_USED} Accept the AI voice notice to use the standard voice.`;

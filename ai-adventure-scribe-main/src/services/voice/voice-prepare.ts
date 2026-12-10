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
export const STANDARD_FALLBACK_INLINE =
  'Premium voice is not available right now. Playing the standard voice.';

export const VOICE_PREPARE_TIMEOUT_MESSAGE = 'Voice took too long to prepare';

/** Toast title, announced once per page load, when a clip comes from Standard instead of premium. */
export const STANDARD_FALLBACK_NOTICE_TITLE = 'Using the standard voice';

/** Toast text for the same notice (#1923). */
export const STANDARD_FALLBACK_NOTICE_DESCRIPTION =
  'Premium voice is not available right now. Using the standard voice.';

/** One-time note for a proxy `code`. Any other failure keeps the sentence above. */
export function standardFallbackNotice(code: string | undefined): string {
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

import type { DmProviderKeyLimitError } from '@/infrastructure/api/rest-client';

export const STORYTELLER_SILENT_MESSAGE =
  'The storyteller did not answer. Your message is still here.';
export const STORYTELLER_SILENT_COUNTED_MESSAGE = `${STORYTELLER_SILENT_MESSAGE} This try counted as one of today's messages.`;

/** #46: what the player reads for a storyteller outage; null for the key limit, which has its own words. */
export function outageMessage(error: DmProviderKeyLimitError): string | null {
  if (error.reason === 'llm_provider_key_limit') return null;
  return error.reason === 'llm_generate_unavailable_counted'
    ? STORYTELLER_SILENT_COUNTED_MESSAGE
    : STORYTELLER_SILENT_MESSAGE;
}

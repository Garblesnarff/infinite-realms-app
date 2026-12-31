import { fetchWithAuth } from '@/infrastructure/api/rest-client';
import { getAccessToken } from '@/services/auth/TokenService';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the body of GET /v1/llm/quota
type QuotaBody = any;

let running: { token: string | null; read: Promise<QuotaBody | null> } | null = null;

async function readBody(): Promise<QuotaBody | null> {
  const response = await fetchWithAuth('/v1/llm/quota', {
    headers: { 'Content-Type': 'application/json' },
  });
  return response.ok ? response.json() : null;
}

/**
 * The body of `GET /v1/llm/quota`, or null when the server refused. The plan hook and the account
 * page ask at the same moment, so a read that still runs for this sign-in is shared (#2344).
 */
export function readQuota(): Promise<QuotaBody | null> {
  const token = getAccessToken();
  if (running?.token === token) return running.read;
  const own = { token, read: readBody() };
  running = own;
  const end = (): void => {
    if (running === own) running = null;
  };
  own.read.then(end, end);
  return own.read;
}

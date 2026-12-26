/**
 * The address of the caller, as our own proxy reports it: `X-Real-IP` (nginx sets it to the
 * connection's address and replaces what the caller sent), else the LAST `X-Forwarded-For` entry
 * (the one the proxy appended). The entries before it are the caller's own text and are not read.
 *
 * Null when the proxy headers are not trusted (`TRUST_PROXY_HEADERS`) or name no address.
 */
export function clientIp(request: Request): string | null {
  const trusted =
    process.env.TRUST_PROXY_HEADERS === 'true' || process.env.TRUST_PROXY_HEADERS === '1';
  if (!trusted) return null;
  return (
    request.headers.get('x-real-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() ||
    null
  );
}

import { BlockList, isIPv6 } from 'node:net';

/** Cloudflare's published edge ranges (cloudflare.com/ips, last changed 2023-09-28). */
const CLOUDFLARE_RANGES = [
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '108.162.192.0/18',
  '131.0.72.0/22',
  '141.101.64.0/18',
  '162.158.0.0/15',
  '172.64.0.0/13',
  '173.245.48.0/20',
  '188.114.96.0/20',
  '190.93.240.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '2400:cb00::/32',
  '2405:8100::/32',
  '2405:b500::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
];

const cloudflare = new BlockList();
for (const range of CLOUDFLARE_RANGES) {
  const [network = '', bits] = range.split('/');
  cloudflare.addSubnet(network, Number(bits), isIPv6(network) ? 'ipv6' : 'ipv4');
}

/**
 * The address of the caller, as our own proxies report it.
 *
 * nginx reports the connection it accepted: `X-Real-IP`, or the LAST `X-Forwarded-For` entry. In
 * production that is an edge server of Cloudflare, which all visitors share, so for such a
 * connection it is the visitor that Cloudflare names (`CF-Connecting-IP`, or the entry it appended
 * before nginx's). Cloudflare's headers on any other connection, and every earlier entry, are the
 * caller's own text and are not read.
 *
 * Null when the proxy headers are not trusted (`TRUST_PROXY_HEADERS`) or name no address.
 */
export function clientIp(request: Request): string | null {
  const trusted =
    process.env.TRUST_PROXY_HEADERS === 'true' || process.env.TRUST_PROXY_HEADERS === '1';
  if (!trusted) return null;
  const forwarded = (request.headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((ip) => ip.trim());
  const connection = request.headers.get('x-real-ip')?.trim() || forwarded.at(-1) || null;
  if (!connection || !cloudflare.check(connection, isIPv6(connection) ? 'ipv6' : 'ipv4')) {
    return connection;
  }
  return request.headers.get('cf-connecting-ip')?.trim() || forwarded.at(-2) || connection;
}

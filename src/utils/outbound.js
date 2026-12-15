import dns from 'node:dns';
import { isIP } from 'node:net';
import { Agent } from 'undici';

// Only the operator may permit loopback/private egress (e.g. for local fixtures).
// A URL supplied by a Stremio user or by a scraped player must not opt in.
export const allowPrivateNetwork = process.env.ALLOW_PRIVATE_NETWORK === '1'
  || process.env.NODE_TEST_CONTEXT === 'child-v8';

export function isBlockedIp(raw) {
  const address = String(raw || '').replace(/^\[|\]$/g, '');
  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99)))
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      || (a === 203 && b === 0 && c === 113); // reserved / documentation ranges
  }
  if (isIP(address) === 6) {
    // Public IPv6 unicast is 2000::/3. This also rejects IPv4-mapped,
    // loopback, link-local and unique-local addresses, without DNS rebinding.
    return !/^[23][0-9a-f]{3}:/i.test(address);
  }
  return true;
}

export function assertOutboundUrl(raw, { allowPrivate = allowPrivateNetwork } = {}) {
  const url = new URL(String(raw));
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Unsupported outbound protocol');
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost')
    || host.endsWith('.local') || host.endsWith('.internal') || (isIP(host) && isBlockedIp(host)))) {
    throw new Error('Blocked private outbound address');
  }
  return url.href;
}

// Validate the actual connected IP as well as the URL: a public-looking DNS
// name must not be able to resolve (or rebind) to a private address.
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const allowed = addresses.filter(({ address }) => !isBlockedIp(address));
    if (!allowed.length) return callback(new Error('Blocked private DNS response'));
    if (options.all) return callback(null, allowed);
    return callback(null, allowed[0].address, allowed[0].family);
  });
}

export const publicOnlyDispatcher = new Agent({ connect: { lookup: publicLookup } });

import dns from 'node:dns/promises';
import net from 'node:net';

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<ResolvedAddress[]>;

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
]);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase().split('%')[0];
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // fc00::/7 ULA
  if (
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb')
  ) {
    return true; // fe80::/10 link-local
  }
  if (normalized.startsWith('ff')) return true; // ff00::/8 multicast

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:169.254.169.254)
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) {
      return isPrivateIpv4(mapped);
    }
    return true;
  }

  return false;
}

export function isPublicIpAddress(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) {
    return !isPrivateIpv4(ip);
  }
  if (version === 6) {
    return !isPrivateIpv6(ip);
  }
  return false;
}

const defaultLookup: DnsLookupFn = async (hostname: string) => {
  const results = await dns.lookup(hostname, { all: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
};

export async function validateWebhookUrl(
  rawUrl: string,
  lookupFn: DnsLookupFn = defaultLookup,
): Promise<{ url: URL; resolvedAddress: ResolvedAddress }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid webhook URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Webhook URL must use HTTPS');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Webhook URL must not contain credentials');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Webhook URL hostname is not allowed');
  }

  if (net.isIP(hostname)) {
    if (!isPublicIpAddress(hostname)) {
      throw new Error('Webhook URL must resolve to a public IP address');
    }
    return {
      url: parsed,
      resolvedAddress: {
        address: hostname,
        family: net.isIPv4(hostname) ? 4 : 6,
      },
    };
  }

  let addresses: ResolvedAddress[];
  try {
    addresses = await lookupFn(hostname);
  } catch {
    throw new Error('Unable to resolve webhook hostname');
  }

  if (addresses.length === 0) {
    throw new Error('Webhook hostname did not resolve to any address');
  }

  for (const addr of addresses) {
    if (!isPublicIpAddress(addr.address)) {
      throw new Error('Webhook URL must resolve only to public IP addresses');
    }
  }

  return {
    url: parsed,
    resolvedAddress: addresses[0],
  };
}

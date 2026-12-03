import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
}

export interface SafeFetchResult {
  requested_url: string;
  final_url: string;
  status: number;
  content_type: string;
  body: string;
  bytes_read: number;
  redirects: string[];
}

const DEFAULT_USER_AGENT = 'TombolaIntakeBot/0.1';

export async function fetchPublicPage(inputUrl: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxBytes = options.maxBytes ?? 1_500_000;
  const maxRedirects = options.maxRedirects ?? 5;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;

  let currentUrl = inputUrl;
  const redirects: string[] = [];

  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
    const validated = await assertPublicHttpUrl(currentUrl);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      response = await fetch(validated, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'accept': 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5,*/*;q=0.1',
          'user-agent': userAgent,
        },
      });
    } catch (error) {
      clearTimeout(timeout);
      throw new Error(`fetch failed for ${currentUrl}: ${errorMessage(error)}`);
    }

    try {
      if (isRedirectStatus(response.status)) {
        const location = response.headers.get('location');
        if (!location) throw new Error(`redirect ${response.status} did not include a location header`);
        const nextUrl = new URL(location, validated).toString();
        redirects.push(nextUrl);
        currentUrl = nextUrl;
        continue;
      }

      const contentType = response.headers.get('content-type') ?? '';
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} while fetching ${currentUrl}`);
      }
      if (contentType && !/text\/html|application\/xhtml\+xml|text\/plain/i.test(contentType)) {
        throw new Error(`unsupported content type '${contentType}' at ${currentUrl}`);
      }

      const contentLength = Number(response.headers.get('content-length') ?? '0');
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        throw new Error(`response exceeded byte budget before download (${contentLength} > ${maxBytes})`);
      }

      const body = await readLimitedBody(response, maxBytes);
      clearTimeout(timeout);
      return {
        requested_url: inputUrl,
        final_url: validated.toString(),
        status: response.status,
        content_type: contentType,
        body: body.text,
        bytes_read: body.bytesRead,
        redirects,
      };
    } catch (error) {
      clearTimeout(timeout);
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new Error(`too many redirects while fetching ${inputUrl} (max ${maxRedirects})`);
}

export async function assertPublicHttpUrl(inputUrl: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(inputUrl);
  } catch {
    throw new Error(`invalid URL '${inputUrl}'`);
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`URL protocol must be http or https, got '${url.protocol}'`);
  }
  if (url.username || url.password) {
    throw new Error('URLs with embedded credentials are not allowed');
  }
  if (url.port && !['80', '443'].includes(url.port)) {
    throw new Error(`non-standard port '${url.port}' is not allowed for public intake`);
  }

  const hostname = normalizeHostname(url.hostname);
  if (!hostname) throw new Error('URL hostname is empty');
  if (isBlockedHostname(hostname)) {
    throw new Error(`hostname '${hostname}' is not a public intake target`);
  }

  const ipVersion = isIP(hostname);
  if (ipVersion !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`IP address '${hostname}' is private or reserved`);
    }
    return url;
  }

  let addresses;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch (error) {
    throw new Error(`could not resolve public hostname '${hostname}': ${errorMessage(error)}`);
  }

  if (addresses.length === 0) {
    throw new Error(`hostname '${hostname}' did not resolve to an address`);
  }
  const privateAddress = addresses.find((entry) => isPrivateOrReservedIp(entry.address));
  if (privateAddress) {
    throw new Error(`hostname '${hostname}' resolves to private/reserved address ${privateAddress.address}`);
  }

  return url;
}

export function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === '0.0.0.0';
}

export function isPrivateOrReservedIp(address: string): boolean {
  const normalized = normalizeHostname(address).toLowerCase();
  const version = isIP(normalized);
  if (version === 4) {
    const parts = normalized.split('.').map((part) => Number(part));
    const [a, b] = parts;
    return a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224;
  }
  if (version === 6) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (normalized.startsWith('ff')) return true;
    if (normalized.startsWith('2001:db8')) return true;
    const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateOrReservedIp(mapped[1]);
  }
  return false;
}

function normalizeHostname(hostname: string): string {
  return hostname.replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '').toLowerCase();
}

function isRedirectStatus(status: number): boolean {
  return [301, 302, 303, 307, 308].includes(status);
}

async function readLimitedBody(response: Response, maxBytes: number): Promise<{ text: string; bytesRead: number }> {
  if (!response.body) {
    const text = await response.text();
    const bytesRead = new TextEncoder().encode(text).byteLength;
    if (bytesRead > maxBytes) throw new Error(`response exceeded byte budget (${bytesRead} > ${maxBytes})`);
    return { text, bytesRead };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      bytesRead += value.byteLength;
      if (bytesRead > maxBytes) {
        await reader.cancel('byte budget exceeded').catch(() => undefined);
        throw new Error(`response exceeded byte budget (${bytesRead} > ${maxBytes})`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(bytesRead);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    text: new TextDecoder('utf-8').decode(merged),
    bytesRead,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

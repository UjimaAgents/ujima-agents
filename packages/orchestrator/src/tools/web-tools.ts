import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { z } from 'zod';
import { assertWorkspaceBoundary } from '@ujima/shared/workspace';
import { capText } from '../utils/capped-text.js';
import { errorMessage } from '../utils/error-message.js';
import { resolveBinaryPath, CURL_BINARY } from './binary-resolver.js';
import type { OrchestratorTool } from './types.js';
import { assertAgentWritePermitted } from './workspace-tools.js';

const FETCH_MAX_BYTES = 5 * 1024 * 1024;
const DOWNLOAD_MAX_BYTES = 100 * 1024 * 1024;
const MAX_REDIRECTS = 10;

const FetchSchema = z.object({
  url: z.string().min(1),
  timeout: z.number().int().min(1).max(600).default(30),
});

// Schema-facing field is `file_path` (matches workspace tools) so
// Gemini doesn't see `resourcePath` anywhere in any palette and
// misapply it to channel.* / self.* via additionalProperties:false.
const DownloadSchema = z.object({
  url: z.string().min(1),
  file_path: z.string().min(1),
  timeout: z.number().int().min(1).max(600).default(30),
});

export const fetchTool: OrchestratorTool<typeof FetchSchema> = {
  id: 'fetch',
  schema: FetchSchema,
  toInvocation: (args) => ({
    action: 'read',
    resourceType: 'message',
    input: args,
  }),
  execute: async ({ invocation }) => {
    const folder = await mkdtemp(join(tmpdir(), 'ujima-fetch-'));
    try {
      const file = join(folder, 'body');
      const page = await requestToFile(invocation.input, file, FETCH_MAX_BYTES);
      return {
        ...page,
        content: capText(
          await readFile(file, 'utf8'),
          'To see them, save the page with download and read the file with view or grep.',
        ),
      };
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
};

export const downloadTool: OrchestratorTool<typeof DownloadSchema> = {
  id: 'download',
  schema: DownloadSchema,
  toInvocation: (args) => ({
    action: 'write',
    resourceType: 'file',
    resourcePath: args.file_path,
    input: {
      url: args.url,
      timeout: args.timeout,
    },
  }),
  execute: async ({ invocation, team }) => {
    if (!invocation.resourcePath) {
      throw new Error('file_path is required (the destination workspace file path)');
    }
    assertAgentWritePermitted(team.workspace.root, invocation.memberId, invocation.resourcePath);
    const target = assertWorkspaceBoundary(team.workspace.root, invocation.resourcePath);

    // Written next to the target and moved into place, so a failure leaves the old file as it was.
    await mkdir(dirname(target), { recursive: true });
    const partial = join(dirname(target), `.${basename(target)}.${randomUUID()}.part`);
    try {
      const { contentType } = await requestToFile(invocation.input, partial, DOWNLOAD_MAX_BYTES);
      const { size } = await stat(partial);
      await rename(partial, target);
      return { success: true, path: target, bytesWritten: size, contentType };
    } finally {
      await rm(partial, { force: true });
    }
  },
};

/** Saves the answer in `file`. Follows redirects itself, so that every address is checked first. */
async function requestToFile(
  input: Record<string, unknown>,
  file: string,
  maxBytes: number,
): Promise<{ url: string; status: number; contentType: string }> {
  const seconds = typeof input.timeout === 'number' ? Math.max(1, Math.min(input.timeout, 600)) : 30;
  const deadline = Date.now() + seconds * 1000;
  let url = new URL(String(input.url ?? ''));

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const addresses = await resolvePublicAddresses(url);
    await writeFile(file, ''); // curl leaves the file alone when an answer has no body.
    const { status, redirectUrl, contentType } = await curl(url, addresses, file, deadline, maxBytes);
    if (status >= 400) throw new Error(`Request failed with status code ${status}`);
    if (redirectUrl) {
      url = new URL(redirectUrl);
      continue;
    }
    if ((await stat(file)).size > maxBytes) {
      throw new Error(`Response is too large. Maximum size is ${maxBytes} bytes`);
    }
    return { url: url.toString(), status, contentType };
  }
  throw new Error(`Request stopped after ${MAX_REDIRECTS} redirects`);
}

function curl(
  url: URL,
  addresses: string[],
  file: string,
  deadline: number,
  maxBytes: number,
): Promise<{ status: number; redirectUrl: string; contentType: string }> {
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  const args = [
    '-q', // Must be first. Ignores ~/.curlrc, which could turn redirects back on.
    '-sS',
    '--proto', '=http,https',
    '--max-time', String(Math.max(1, Math.ceil((deadline - Date.now()) / 1000))),
    '--max-filesize', String(maxBytes),
    // Connect to the addresses that were checked, not to what a second lookup returns.
    ...(addresses.length ? ['--resolve', `${url.hostname}:${port}:${addresses.join(',')}`] : []),
    '-o', file,
    '-w', '%{http_code}\n%{redirect_url}\n%{content_type}',
    '--',
    url.toString(),
  ];
  return new Promise((resolve, reject) => {
    execFile(resolveBinaryPath(CURL_BINARY, 'CURL_BIN_PATH'), args, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`Request failed: ${stderr.trim().slice(0, 300) || errorMessage(error)}`));
        return;
      }
      const [status, redirectUrl = '', contentType = ''] = stdout.split('\n');
      resolve({ status: Number(status), redirectUrl, contentType: contentType.replace(/;.*$/, '').trim() });
    });
  });
}

/** Returns the addresses of a host name, or none when the URL already holds an address. */
async function resolvePublicAddresses(url: URL): Promise<string[]> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('URL must start with http:// or https://');
  }
  if (url.username || url.password) {
    throw new Error('URL credentials are not allowed');
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isBlockedHostname(host)) {
    throw new Error('URL host is not allowed');
  }

  const literal = isIP(host) !== 0;
  const addresses = literal
    ? [host]
    : (await lookup(host, { all: true, verbatim: true })).map(({ address }) => address);
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new Error('URL resolves to a private or link-local address');
  }
  return literal ? [] : addresses.map((address) => (isIP(address) === 6 ? `[${address}]` : address));
}

function isBlockedHostname(host: string): boolean {
  return (
    host === 'localhost' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local')
  );
}

const PRIVATE_ADDRESSES = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['224.0.0.0', 3],
] as const) {
  PRIVATE_ADDRESSES.addSubnet(network, prefix);
  // The same network seen through an IPv6-only connection (NAT64).
  PRIVATE_ADDRESSES.addSubnet(`64:ff9b::${network}`, 96 + prefix, 'ipv6');
}
PRIVATE_ADDRESSES.addSubnet('::', 96, 'ipv6');
PRIVATE_ADDRESSES.addSubnet('2002::', 16, 'ipv6');
PRIVATE_ADDRESSES.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_ADDRESSES.addSubnet('fe80::', 10, 'ipv6');
PRIVATE_ADDRESSES.addSubnet('ff00::', 8, 'ipv6');

function isPrivateAddress(address: string): boolean {
  // Also matches an IPv4 address that is written as IPv6, such as ::ffff:7f00:1.
  return PRIVATE_ADDRESSES.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

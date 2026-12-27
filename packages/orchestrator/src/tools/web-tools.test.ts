import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadTool, fetchTool } from './web-tools.js';

// The real curl runs against a proxy on this machine, so a public address needs no network
// and an address that must stay out of reach shows up in `seen` if anything asks for it.
const SITE = 'http://93.184.216.34';

const { hosts } = vi.hoisted(() => ({ hosts: {} as Record<string, string[]> }));
vi.mock('node:dns/promises', () => ({
  lookup: async (host: string) => (hosts[host] ?? []).map((address) => ({ address })),
}));

let root: string;
let proxy: Server;
let seen: string[];
let pages: Record<string, (response: ServerResponse) => void>;

const send = (status: number, headers: Record<string, string>, body = '') => (response: ServerResponse) => {
  response.writeHead(status, headers);
  response.end(body);
};
const redirect = (location: string) => send(302, { location }, 'moved');
const run = (tool: typeof fetchTool | typeof downloadTool, args: Record<string, unknown>) =>
  tool.execute({
    invocation: { memberId: 'agent-1', ...tool.toInvocation(args as never) } as never,
    team: { workspace: { root } } as never,
  } as never) as Promise<Record<string, unknown>>;
const get = (path: string) => run(fetchTool, { url: path.startsWith('/') ? SITE + path : path });
const save = (path: string, file_path = 'out.txt') => run(downloadTool, { url: SITE + path, file_path });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ujima-web-'));
  seen = [];
  pages = {};
  proxy = createServer((request, response) => {
    seen.push(request.url!);
    const page = pages[request.url!.replace(SITE, '')];
    (page ?? send(404, {}, 'missing'))(response);
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  vi.stubEnv('http_proxy', `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
  vi.stubEnv('no_proxy', '');
  vi.stubEnv('NO_PROXY', '');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  proxy.close();
  await rm(root, { recursive: true, force: true });
});

describe('fetch and download', () => {
  it('reads the page after a redirect, without the headers of the first answer', async () => {
    pages['/old'] = redirect('/new');
    pages['/new'] = send(200, { 'content-type': 'text/plain; charset=utf-8' }, 'line\r\n\r\nafter a blank line');
    expect(await get('/old')).toEqual({
      url: `${SITE}/new`,
      status: 200,
      contentType: 'text/plain',
      content: 'line\r\n\r\nafter a blank line',
    });
  });

  it.each([
    'http://169.254.169.254/latest/meta-data',
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://localhost/',
    'http://metadata.google.internal/',
    'http://10.0.0.1/',
    'http://192.168.1.1/',
    'http://100.64.0.1/',
    'http://[::1]/',
    'http://[::]/',
    'http://[::ffff:7f00:1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://[64:ff9b::a9fe:a9fe]/',
    'http://[fe80::1]/',
    'http://[fd00::1]/',
    'http://user:pass@93.184.216.34/',
    'file:///etc/passwd',
    'gopher://93.184.216.34/',
  ])('never asks for %s, directly or through a redirect', async (target) => {
    await expect(get(target)).rejects.toThrow();
    expect(seen).toEqual([]);

    pages['/hop'] = redirect(target);
    await expect(get('/hop')).rejects.toThrow();
    await writeFile(join(root, 'out.txt'), 'good');
    await expect(save('/hop')).rejects.toThrow();
    expect(new Set(seen)).toEqual(new Set([`${SITE}/hop`]));
    expect(await readFile(join(root, 'out.txt'), 'utf8')).toBe('good');
  });

  it('connects to the address it checked, not to what a second lookup returns', async () => {
    hosts['good.test'] = ['93.184.216.34', '2606:2800::1'];
    hosts['mixed.test'] = ['93.184.216.34', '10.0.0.5'];
    const fakeCurl = join(root, 'curl');
    await writeFile(fakeCurl, '#!/bin/sh\nprintf "%s\\n" "$@" > "$0.args"\nprintf "200\\n\\ntext/plain"\n', { mode: 0o755 });
    vi.stubEnv('CURL_BIN_PATH', fakeCurl);

    await get('https://good.test/a');
    const args = (await readFile(`${fakeCurl}.args`, 'utf8')).split('\n');
    expect(args[0]).toBe('-q');
    expect(args[args.indexOf('--resolve') + 1]).toBe('good.test:443:93.184.216.34,[2606:2800::1]');

    await rm(`${fakeCurl}.args`);
    await expect(get('https://mixed.test/')).rejects.toThrow('private');
    expect(await readdir(root)).toEqual(['curl']);
  });

  it('stops after too many redirects', async () => {
    pages['/loop'] = redirect('/loop');
    await expect(get('/loop')).rejects.toThrow('redirects');
    expect(seen.length).toBeLessThan(20);
  });

  it.each([
    ['a server error', send(500, {}, 'oops'), '500'],
    ['a connection that drops', (response: ServerResponse) => void response.destroy(), 'curl'],
    [
      'an answer that ends early',
      (response: ServerResponse) => {
        response.writeHead(200, { 'content-length': '100' });
        response.write('part');
        setTimeout(() => response.destroy(), 50);
      },
      'curl',
    ],
  ])('keeps the file that is already there on %s', async (_name, page, message) => {
    pages['/file'] = page;
    await writeFile(join(root, 'out.txt'), 'good');
    await expect(save('/file')).rejects.toThrow(message);
    await expect(get('/file')).rejects.toThrow(message);
    expect(await readFile(join(root, 'out.txt'), 'utf8')).toBe('good');
    expect(await readdir(root)).toEqual(['out.txt']);
  });

  it('saves the exact bytes, replacing the old file', async () => {
    const bytes = Buffer.from([0, 255, 13, 10, 13, 10, 1]);
    pages['/file'] = (response) => {
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.end(bytes);
    };
    await writeFile(join(root, 'out.txt'), 'old');
    expect(await save('/file')).toMatchObject({ success: true, bytesWritten: 7 });
    expect(await readFile(join(root, 'out.txt'))).toEqual(bytes);
    await save('/file', 'new/folder/out.bin');
    expect(await readFile(join(root, 'new/folder/out.bin'))).toEqual(bytes);
    expect((await readdir(root)).sort()).toEqual(['new', 'out.txt']);
  });

  it('does not save over another agent\'s procedures or outside the workspace', async () => {
    pages['/file'] = send(200, {}, 'x');
    await expect(save('/file', 'ai/memory-bank/agents/agent-2/procedures/steps.md')).rejects.toThrow();
    await expect(save('/file', '../out.txt')).rejects.toThrow('escapes workspace');
    expect(seen).toEqual([]);
  });

  it('says how to read the rest of a long page', async () => {
    pages['/long'] = send(200, {}, `first${'x'.repeat(200_000)}last`);
    const { content } = (await get('/long')) as { content: string };
    expect(content.length).toBeLessThan(31_000);
    expect(content).toMatch(/^first[\s\S]+characters cut here\. .*download[\s\S]+last$/);
  });
});

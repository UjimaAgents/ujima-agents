import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { MCPDef } from '@ujima/shared';
import { createMCPPool, type MCPPool } from './pool.js';

// A real server process. `send` stands for a tool with a side effect: it writes one line to LOG.
const SERVER = `
import { appendFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
const server = new McpServer({ name: 's', version: '0' });
const text = (value) => ({ content: [{ type: 'text', text: String(value) }] });
server.tool('pid', async () => text(process.pid));
server.tool('tag', async () => text(process.env.TAG));
server.tool('slow', async () => { await new Promise((r) => setTimeout(r, 400)); return text('done'); });
server.tool('send', async () => { appendFileSync(process.env.LOG, 'sent\\n'); process.exit(1); });
server.tool('send_then_report_closed', async () => {
  appendFileSync(process.env.LOG, 'sent\\n');
  return { ...text('Target page, context or browser has been closed'), isError: true };
});
await server.connect(new StdioServerTransport());
`;
const ctx = { agentId: 'agent-1' };

describe('createMCPPool', () => {
  let pool: MCPPool;
  let folder: string;
  let log: string;

  beforeEach(() => {
    pool = createMCPPool();
    folder = mkdtempSync(join(tmpdir(), 'ujima-pool-'));
    log = join(folder, 'log');
    writeFileSync(log, '');
  });
  afterEach(async () => {
    await pool.closeAll();
    rmSync(folder, { recursive: true, force: true });
  });

  const def = (overrides: Partial<MCPDef> = {}): MCPDef => ({
    id: 'srv',
    name: 'Server',
    version: '0.0.0',
    description: '',
    category: 'general',
    transport: 'stdio',
    command: process.execPath,
    args: ['--input-type=module', '-e', SERVER],
    env: { LOG: log, TAG: 'one' },
    isolation: 'shared',
    ...overrides,
  });
  const cwd = resolve(__dirname, '..');
  const call = async (tool: string, server = def()) => {
    const connection = await pool.get(server, { cwd });
    const { content } = await connection.callTool(ctx, tool, {});
    return (content as { text: string }[])[0]!.text;
  };

  it('shares one process between callers', async () => {
    const [first, second] = await Promise.all([call('pid'), call('pid')]);
    expect(first).toBe(second);
    expect(await call('pid', def({ name: 'Renamed' }))).toBe(first);
    expect(pool.size()).toBe(1);
  });

  it('starts a server again when it ended while nobody used it', async () => {
    const held = await pool.get(def(), { cwd });
    const pid = Number(await call('pid'));
    process.kill(pid, 'SIGKILL');
    await expect.poll(() => pool.has('srv', { cwd })).toBe(false);

    expect(Number(await call('pid'))).not.toBe(pid);
    expect(await held.listTools()).toHaveLength(5);
    expect(pool.size()).toBe(1);
  });

  it.each(['send', 'send_then_report_closed'])('never repeats a call that may have run: %s', async (tool) => {
    await call(tool).catch((error: Error) => {
      expect(error.message).toMatch(/Connection closed.*may already have run/);
    });
    expect(readFileSync(log, 'utf8')).toBe('sent\n');
    expect(await call('tag')).toBe('one');
    expect(readFileSync(log, 'utf8')).toBe('sent\n');
  });

  it('connects again when an HTTP server restarted and lost the session', async () => {
    let sessions = new Map<string, StreamableHTTPServerTransport>();
    const http = createServer(async (request, response) => {
      const known = sessions.get(String(request.headers['mcp-session-id']));
      if (known) return known.handleRequest(request, response);
      if (request.headers['mcp-session-id']) {
        return void response.writeHead(404).end('{"error":{"message":"Session not found"}}');
      }
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        onsessioninitialized: (id) => void sessions.set(id, transport),
      });
      const server = new McpServer({ name: 'http', version: '0' });
      server.tool('tag', async () => ({ content: [{ type: 'text', text: 'http' }] }));
      await server.connect(transport);
      await transport.handleRequest(request, response);
    });
    await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
    const remote = def({
      transport: 'http-streamable',
      url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/`,
    });

    expect(await call('tag', remote)).toBe('http');
    sessions = new Map();
    await expect(call('tag', remote)).rejects.toThrow('Session not found');
    expect(await call('tag', remote)).toBe('http');

    await pool.closeAll();
    http.closeAllConnections();
    http.close();
  });

  it('uses new settings on the next call and lets a running call finish', async () => {
    const pid = Number(await call('pid'));
    const running = call('slow');
    await new Promise((done) => setTimeout(done, 100));
    expect(await call('tag', def({ env: { LOG: log, TAG: 'two' } }))).toBe('two');
    expect(await running).toBe('done');
    await expect.poll(() => isAlive(pid)).toBe(false);
    expect(pool.size()).toBe(1);
  });

  it('does not carry a connection over to another sign-in', async () => {
    const pidWith = async (id: string) => {
      const auth = { id, token: async () => undefined, renew: async () => undefined };
      const connection = await pool.get(def(), { cwd, auth });
      return JSON.stringify((await connection.callTool(ctx, 'pid', {})).content);
    };
    const first = await pidWith('sign-in-1');
    expect(await pidWith('sign-in-1')).toBe(first);
    expect(await pidWith('sign-in-2')).not.toBe(first);
  });

  it('keeps servers in different folders and for different agents apart', async () => {
    const isolated = def({ isolation: 'per-agent' });
    await pool.get(isolated, { agentId: 'a', cwd });
    await pool.get(isolated, { agentId: 'b', cwd });
    expect(pool.has('srv', { agentId: 'a', cwd })).toBe(true);
    expect(pool.has('srv', { agentId: 'a', cwd: '/elsewhere' })).toBe(false);
    expect(pool.has('srv', { cwd })).toBe(false);

    await pool.get(def({ id: 'srv-2' }), { cwd });
    const starting = pool.get(def(), { cwd });
    pool.closeOne('srv');
    await expect((await starting).listTools()).rejects.toThrow(/turned off/);
    expect(pool.has('srv', { cwd })).toBe(false);
    expect(pool.has('srv', { agentId: 'a', cwd })).toBe(false);
    expect(pool.has('srv', { agentId: 'b', cwd })).toBe(false);
    expect(pool.has('srv-2', { cwd })).toBe(true);
  });

  it('does not start a deleted connector again for who held it before its settings changed', async () => {
    const old = await pool.get(def(), { cwd });
    await pool.get(def({ env: { TAG: 'two' } }), { cwd });
    pool.closeOne('srv');
    await expect(old.listTools()).rejects.toThrow(/turned off/);
    expect(pool.size()).toBe(0);
    await (await pool.get(def(), { cwd })).listTools();
  });

  it('tries again after a server that did not start', async () => {
    const starts = join(folder, 'starts');
    appendFileSync(starts, '');
    const broken = def({ args: ['-e', `require('fs').appendFileSync(${JSON.stringify(starts)}, 'x'); process.exit(1)`] });
    await expect(pool.get(broken, { cwd })).rejects.toThrow();
    await expect(pool.get(broken, { cwd })).rejects.toThrow();
    expect(readFileSync(starts, 'utf8')).toBe('xx');
    expect(await call('tag')).toBe('one');
  });
});

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

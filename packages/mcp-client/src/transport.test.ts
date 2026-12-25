import { afterEach, expect, it, vi } from 'vitest';
import type { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { buildTransport } from './transport';

afterEach(() => vi.unstubAllEnvs());

it('gives a connector its own settings but none of our secrets', async () => {
  vi.stubEnv('OPENAI_API_KEY', 'ours');
  vi.stubEnv('UJIMA_TOKEN', 'ours');
  const transport = buildTransport({
    id: 'env',
    name: 'Env',
    version: '0.0.0',
    description: '',
    category: 'general',
    transport: 'stdio',
    command: process.execPath,
    args: ['-e', 'process.stderr.write(JSON.stringify(process.env))'],
    env: { GITHUB_TOKEN: 'declared' },
    isolation: 'shared',
  }) as StdioClientTransport;
  let output = '';
  transport.stderr!.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const closed = new Promise<void>((resolve) => {
    transport.onclose = resolve;
  });
  await transport.start();
  await closed;

  const env = JSON.parse(output) as Record<string, string>;
  expect(env.GITHUB_TOKEN).toBe('declared');
  expect(env.PATH).toBe(process.env.PATH);
  expect(env).not.toHaveProperty('OPENAI_API_KEY');
  expect(env).not.toHaveProperty('UJIMA_TOKEN');
});

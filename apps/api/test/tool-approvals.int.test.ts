import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiServices, type ApiServices } from '@ujima/orchestrator';
import { createPermissionMiddleware } from '@ujima/permissions';
import { createOnboardedFixture } from './helpers/create-onboarded-fixture.js';

type ToolCall = { toolName: string; input: Record<string, unknown> };

/** An OpenAI-compatible model on this machine. Each entry of `script()` is one model step. */
function startScriptedModel(nextStep: () => ToolCall[] | undefined): Promise<Server> {
  let callCount = 0;
  const server = createServer((_request, response) => {
    const calls = nextStep();
    const delta = calls
      ? {
          tool_calls: calls.map((call, index) => ({
            index,
            id: `call-${++callCount}`,
            type: 'function',
            function: { name: call.toolName, arguments: JSON.stringify(call.input) },
          })),
        }
      : { content: 'Done.' };
    const chunk = (part: object, finish_reason: string | null) =>
      `data: ${JSON.stringify({
        id: 'x',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'm',
        choices: [{ index: 0, delta: part, finish_reason }],
      })}\n\n`;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      `${chunk({ role: 'assistant', ...delta }, null)}${chunk({}, calls ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
    );
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

describe('tool approvals, end to end', () => {
  let fixture: Awaited<ReturnType<typeof createOnboardedFixture>>;
  let services: ApiServices;
  let script: ToolCall[][];
  let completed: string[];
  let model: Server;

  beforeEach(async () => {
    script = [];
    completed = [];
    model = await startScriptedModel(() => script.shift());
    fixture = await createOnboardedFixture({
      providerKeys: { local: 'k' },
      team: {
        roles: [{
          name: 'eng',
          title: 'Engineer',
          instructions: 'Build.',
          workspaceScopes: ['.'],
          tools: [],
          channels: ['general'],
          provider: 'local',
          model: 'm',
        }],
        providers: {
          local: {
            kind: 'ollama',
            defaultModel: 'm',
            models: ['m'],
            baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
          },
        },
        agents: [{ name: 'ava', roleName: 'eng', personalityName: 'direct' }],
      },
    });
    services = createApiServices({
      teamStore: fixture.teamStore,
      repo: fixture.repo,
      workspaces: { get: () => undefined },
      realtime: {
        emit: (_event, payload) => {
          const result = (payload as { toolResult?: { toolCallId: string; result?: { success?: boolean } } }).toolResult;
          if (result?.result?.success) completed.push(result.toolCallId);
        },
      },
      permissions: createPermissionMiddleware({}),
      buildPermissionContext: (input) => ({
        agent: { id: input.memberId, permissions: { allowed_tools: [], blocked_tools: [] } },
        mcp: { id: input.toolId },
        toolName: input.toolId,
        args: input.input,
        textOnly: input.toolId !== 'shell',
        taskId: input.runId,
        sessionId: input.runId,
      }),
    });
    await services.settings.updatePolicies({
      organizationId: fixture.organizationId,
      requireApprovalForWrites: true,
    });
  });

  afterEach(async () => {
    model.close();
    await rm(fixture.archiveRoot, { recursive: true, force: true });
  });

  const file = (name: string) => join(fixture.archiveRoot, name);
  const agentId = () => fixture.repo.listMembers(fixture.organizationId).find((member) => member.name === 'ava')!.id;
  const write = (path: string, content: string): ToolCall => ({
    toolName: 'write',
    input: { file_path: path, content },
  });
  const runAgent = (...steps: ToolCall[][]) => {
    script = steps;
    return services.runs.createRun({
      organizationId: fixture.organizationId,
      agentId: agentId(),
      threadId: fixture.repo.getChannel(fixture.organizationId, 'general')!.id,
    });
  };
  const pending = () => services.approvals.listPending(fixture.organizationId);
  const approve = (approvalId: string, resolution: 'allow_once' | 'allow_always' | 'allow_family') =>
    services.approvals.resolveApproval({
      organizationId: fixture.organizationId,
      approvalId,
      status: 'approved',
      resolution,
      resolverMemberId: fixture.ownerId,
    });
  const runStatus = (runId: string) => fixture.repo.getRun(fixture.organizationId, runId)?.status;

  it('writes an approved file once and leaves the other waiting call alone', async () => {
    const run = await runAgent([write('a.txt', 'A'), write('b.txt', 'B')]);
    expect(run.status).toBe('waiting_for_approval');
    expect(existsSync(file('a.txt'))).toBe(false);
    const [first, second] = ['a.txt', 'b.txt'].map((name) =>
      pending().find((approval) => approval.resourcePath.endsWith(name)),
    );

    await approve(first!.id, 'allow_once');
    await vi.waitFor(() => expect(existsSync(file('a.txt'))).toBe(true));
    await vi.waitFor(() => expect(runStatus(run.id)).toBe('waiting_for_approval'));
    expect(existsSync(file('b.txt'))).toBe(false);
    await writeFile(file('a.txt'), 'changed by the user');

    await approve(second!.id, 'allow_once');
    await vi.waitFor(() => expect(runStatus(run.id)).toBe('completed'));
    expect(await readFile(file('b.txt'), 'utf8')).toBe('B');
    expect(await readFile(file('a.txt'), 'utf8')).toBe('changed by the user');
    expect(completed).toHaveLength(2);
  });

  it('runs a dangerous command once when the agent asked for it twice', async () => {
    const command: ToolCall = {
      toolName: 'shell',
      input: { command: 'echo ran >> log.txt; : git push -f', cwd: '.' },
    };
    const run = await runAgent([command, command]);
    expect(pending()).toHaveLength(1);
    await approve(pending()[0]!.id, 'allow_once');
    await vi.waitFor(() => expect(runStatus(run.id)).toBe('completed'));
    expect(await readFile(file('log.txt'), 'utf8')).toBe('ran\n');
  });

  it('asks again for the same dangerous command after "allow once", also with full access', async () => {
    await services.settings.updatePolicies({
      organizationId: fixture.organizationId,
      shellApprovalMode: 'allow_all',
    });
    const command: ToolCall = {
      toolName: 'shell',
      input: { command: 'echo ran >> log.txt; : git push -f', cwd: '.' },
    };
    const run = await runAgent([command], [command]);
    const [first] = pending();
    await approve(first!.id, 'allow_once');
    await vi.waitFor(() => expect(pending().map(({ id }) => id)).not.toEqual([first!.id]));
    await vi.waitFor(() => expect(pending()).toHaveLength(1));
    expect(runStatus(run.id)).toBe('waiting_for_approval');
    expect(await readFile(file('log.txt'), 'utf8')).toBe('ran\n');
  });

  it('keeps secrets and long text out of the audit log, and still runs the real input', async () => {
    const content = `API_KEY=hunter2-value\n${'x'.repeat(100_000)}`;
    const run = await runAgent([write('.env', content)]);
    await approve(pending()[0]!.id, 'allow_once');
    await vi.waitFor(() => expect(runStatus(run.id)).toBe('completed'));

    expect(await readFile(file('.env'), 'utf8')).toBe(content);
    const events = fixture.repo.listAuditEvents(fixture.organizationId).filter((event) => event.targetId === 'write');
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      const stored = JSON.stringify(event);
      expect(stored).toContain('API_KEY=***');
      expect(stored).not.toContain('hunter2');
      expect(stored.length).toBeLessThan(12_000);
    }
  });

  it('remembers "always allow any edit to this file" for that file only', async () => {
    const run = await runAgent([write('a.txt', 'one')]);
    await approve(pending()[0]!.id, 'allow_family');
    await vi.waitFor(() => expect(runStatus(run.id)).toBe('completed'));

    const second = await runAgent([write('a.txt', 'two')], [write('b.txt', 'two')]);
    expect(await readFile(file('a.txt'), 'utf8')).toBe('two');
    expect(second.status).toBe('waiting_for_approval');
    expect(existsSync(file('b.txt'))).toBe(false);
  });

  it('lists what was always allowed and asks again after it is revoked', async () => {
    for (const command of ['git --version', 'git --exec-path']) {
      const run = await runAgent([{ toolName: 'shell', input: { command, cwd: '.' } }]);
      await approve(pending()[0]!.id, 'allow_always');
      await vi.waitFor(() => expect(runStatus(run.id)).toBe('completed'));
    }
    const run = await runAgent([write('a.txt', 'one')]);
    await approve(pending()[0]!.id, 'allow_family');
    await vi.waitFor(() => expect(runStatus(run.id)).toBe('completed'));

    const { organizationId } = fixture;
    const rules = services.settings.listAllowRules(organizationId);
    expect(rules.map((rule) => [rule.agentId, rule.toolName])).toEqual([
      [agentId(), 'any write'],
      [agentId(), 'git --exec-path'],
      [agentId(), 'git --version'],
    ]);
    expect(rules[0]!.mcpId).toMatch(/a\.txt$/);

    services.settings.revokeAllowRule(organizationId, rules[0]!.mcpId, rules[0]!.toolName);
    expect(services.settings.listAllowRules(organizationId)).toHaveLength(2);
    expect((await runAgent([write('a.txt', 'two')])).status).toBe('waiting_for_approval');
    expect(await readFile(file('a.txt'), 'utf8')).toBe('one');
  });
});

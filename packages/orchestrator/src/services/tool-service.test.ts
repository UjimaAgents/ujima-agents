import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadAgentTeam } from '@ujima/framework';
import { ApprovalRequestSchema, SocketEventNames, orgRoom } from '@ujima/shared';
import { agentManageTool } from '../tools/agent-manage.js';
import { shellTool } from '../tools/shell.js';
import { ToolServiceImpl } from './tool-service-impl.js';
import { createPermissionGatedToolService, type ToolService } from './tool-service.js';
import { createTeamStore } from './team-store.js';
import { ApprovedRunScopeTracker } from '../utils/approved-run-scopes.js';

describe('createPermissionGatedToolService', () => {
  it('creates an approval for destructive commands and bypasses permission once after allowRun', async () => {
    let innerCalls = 0;
    let approvals = 0;
    let lastApprovalScope = '';

    const inner: ToolService = {
      async invoke() {
        innerCalls++;
        return { ok: true, output: { status: 'completed' } };
      },
      allowRun() {
        return undefined;
      },
    };

    const tools = createPermissionGatedToolService(
      inner,
      {
        async check() {
          return {
            allowed: false,
            reason: 'Input matches a destructive pattern and requires explicit approval',
            code: 'destructive_pattern',
            gate: 'approval',
          };
        },
        async recordUsage() {
          return undefined;
        },
        async recordCompletedCall() {
          return undefined;
        },
        setSessionOverride() {
          return undefined;
        },
        clearSessionOverride() {
          return undefined;
        },
        setGovernancePolicy() {
          return undefined;
        },
        getGovernancePolicy() {
          return undefined;
        },
      },
      async () => ({
        agent: {
          id: 'agent-1',
          name: 'Agent',
          persona: 'test',
          model: 'model',
          mcp: 'fs',
          permissions: {
            allowed_tools: [],
            blocked_tools: [],
            rate_limit: { max_session_tokens: 1000 },
          },
          communication: { publishes: [], subscribes: [] },
          escalation: { conditions: [], escalate_to: 'human' },
        },
        mcp: { id: 'fs' },
        toolName: 'shell',
        args: { command: 'rm -rf /', cwd: '/workspace' },
        taskId: 'task-1',
        sessionId: 'session-1',
      }),
      undefined,
      (input) => {
        approvals++;
        lastApprovalScope = input.approvalScope ?? '';
        return { id: `approval-${approvals}` };
      },
    );

    const first = await tools.invoke({
      organizationId: 'org-1',
      runId: 'run-1',
      memberId: 'agent-1',
      toolCallId: 'tool-1',
      toolId: 'shell',
      action: 'execute',
      resourceType: 'shell',
      resourcePath: '/workspace',
      input: { command: 'rm -rf /', cwd: '/workspace' },
    });

    expect(first.ok).toBe(false);
    expect(first.requiresApprovalId).toBe('approval-1');
    expect(approvals).toBe(1);
    expect(lastApprovalScope).toBe('shell:{"cwd":"/workspace","command":"rm","args":["-rf","/"]}');
    expect(innerCalls).toBe(0);

    tools.allowRun('org-1', 'run-1', lastApprovalScope);
    const second = await tools.invoke({
      organizationId: 'org-1',
      runId: 'run-1',
      memberId: 'agent-1',
      toolCallId: 'tool-2',
      toolId: 'shell',
      action: 'execute',
      resourceType: 'shell',
      resourcePath: '/workspace',
      input: { command: 'rm -rf /', cwd: '/workspace' },
    });

    expect(second.ok).toBe(true);
    expect(innerCalls).toBe(1);

    const third = await tools.invoke({
      organizationId: 'org-1',
      runId: 'run-1',
      memberId: 'agent-1',
      toolCallId: 'tool-3',
      toolId: 'shell',
      action: 'execute',
      resourceType: 'shell',
      resourcePath: '/workspace',
      input: { command: 'echo hello', cwd: '/workspace' },
    });

    expect(third.ok).toBe(false);
    expect(third.requiresApprovalId).toBe('approval-2');
    expect(approvals).toBe(2);
    expect(innerCalls).toBe(1);
  });

  it('records a waiting step when the permission gate requests approval', async () => {
    let recorded: { toolCallId: string; approvalId: string } | undefined;
    const inner: ToolService = {
      async invoke() {
        return { ok: true, output: { status: 'completed' } };
      },
      allowRun() {
        return undefined;
      },
    };

    const tools = createPermissionGatedToolService(
      inner,
      {
        async check() {
          return {
            allowed: false,
            reason: 'approval required',
            code: 'requires_approval',
            gate: 'approval',
          };
        },
        async recordUsage() {
          return undefined;
        },
        async recordCompletedCall() {
          return undefined;
        },
        setSessionOverride() {
          return undefined;
        },
        clearSessionOverride() {
          return undefined;
        },
        setGovernancePolicy() {
          return undefined;
        },
        getGovernancePolicy() {
          return undefined;
        },
      },
      async () => ({
        agent: {} as never,
        mcp: { id: 'fs' },
        toolName: 'shell',
        args: {},
        taskId: 'task-1',
        sessionId: 'session-1',
      }),
      undefined,
      () => ({ id: 'approval-1' }),
      (input, approvalId) => {
        recorded = { toolCallId: input.toolCallId, approvalId };
      },
    );

    const result = await tools.invoke({
      organizationId: 'org-1',
      runId: 'run-1',
      memberId: 'agent-1',
      toolCallId: 'tool-1',
      toolId: 'shell',
      action: 'execute',
      resourceType: 'shell',
      resourcePath: '/workspace',
      input: { cwd: '/workspace', command: 'echo hello' },
    });

    expect(result.requiresApprovalId).toBe('approval-1');
    expect(recorded).toEqual({ toolCallId: 'tool-1', approvalId: 'approval-1' });
  });

  it('bypassPermission skips the middleware check and routes straight to the inner tool', async () => {
    // The resume-after-approval path (replayApprovedToolSteps) sets
    // bypassPermission=true when re-invoking an already-approved
    // dispatch tool. Without this short-circuit firing here, the
    // middleware would re-evaluate the policy and re-create an
    // approval row — the dispatch-tier retry loop the dogfood test
    // surfaced. Locks in the contract: both wrappers (outer here,
    // inner in tool-service-impl) must agree to skip when the flag
    // is set.
    let permissionCheckCount = 0;
    let innerCallCount = 0;
    const inner: ToolService = {
      async invoke() {
        innerCallCount++;
        return { ok: true, output: { real: 'result' } };
      },
      allowRun() {
        return undefined;
      },
    };
    const tools = createPermissionGatedToolService(
      inner,
      {
        async check() {
          permissionCheckCount++;
          // Even if the gate WOULD say require_approval, bypass must
          // skip it entirely.
          return {
            allowed: false,
            reason: 'should not be consulted on bypassPermission',
            code: 'requires_approval',
            gate: 'approval',
          };
        },
        async recordUsage() { return undefined; },
        async recordCompletedCall() { return undefined; },
        setSessionOverride() { return undefined; },
        clearSessionOverride() { return undefined; },
        setGovernancePolicy() { return undefined; },
        getGovernancePolicy() { return undefined; },
      },
      async () => ({
        agent: {
          id: 'agent-1', name: 'Agent', persona: 'p', model: 'm', mcp: 'fs',
          permissions: { allowed_tools: [], blocked_tools: [], rate_limit: { max_session_tokens: 1000 } },
          communication: { publishes: [], subscribes: [] },
          escalation: { conditions: [], escalate_to: 'human' },
        },
        mcp: { id: 'fs' },
        toolName: 'mcp',
        args: {},
        taskId: 'task-1',
        sessionId: 'session-1',
      }),
      undefined,
      () => ({ id: 'unused-approval' }),
    );

    const result = await tools.invoke({
      organizationId: 'org-1',
      runId: 'run-1',
      memberId: 'agent-1',
      toolCallId: 'tool-bypass-1',
      toolId: 'mcp',
      action: 'mcp',
      resourceType: 'mcp',
      resourcePath: 'srv:tool',
      input: { mcpServerId: 'srv', mcpServerName: 'srv', toolName: 'tool', args: {} },
      bypassPermission: true,
    });

    // Middleware was NOT consulted (bypass short-circuits both wrappers).
    expect(permissionCheckCount).toBe(0);
    // Inner WAS invoked and returned the real tool result.
    expect(innerCallCount).toBe(1);
    expect(result.ok).toBe(true);
    expect(result.output).toEqual({ real: 'result' });
  });
});

/** A ToolServiceImpl over a real temporary workspace, with one engineer agent and stubbed storage. */
function engineerService(options: {
  root?: string;
  policies?: Record<string, unknown>;
  goalMode?: boolean;
  isGranted?: (scope: string) => boolean;
}) {
  const requested: { resourcePath: string; approvalScope?: string }[] = [];
  const reviewed: unknown[] = [];
  const root = options.root ?? process.cwd();
  const store = createTeamStore();
  store.setTeam(
    loadAgentTeam({
      name: 'Org',
      workspace: { root },
      policies: options.policies,
      providers: { openai: { kind: 'openai', defaultModel: 'gpt-5.4', models: ['gpt-5.4'] } },
      roles: [{
        name: 'engineer',
        title: 'Engineer',
        instructions: 'Build.',
        provider: 'openai',
        model: 'gpt-5.4',
        workspaceScopes: ['.'],
        channels: ['general'],
      }],
      agents: [{ name: 'Agent', roleName: 'engineer' }],
      channels: [{ name: 'general', kind: 'general', topic: 'General' }],
    } as Record<string, unknown>),
    'org-1',
  );
  const service = new ToolServiceImpl(
    store,
    {
      getRun: () => ({ id: 'run-1', threadId: 'thread-1', status: 'running' }),
      getOrganization: () => ({ id: 'org-1', workspace: { root } }),
      getWorkspaceMember: () => null,
      saveWorkspaceMember: (workspaceMember: unknown) => workspaceMember,
      getMember: () => ({ id: 'agent-1', organizationId: 'org-1', kind: 'agent', roleName: 'engineer', name: 'Agent' }),
      getLatestHumanMessageInThread: () => (options.goalMode ? { metadata: { goalMode: true } } : null),
      hasApprovalGrant: (input: { approvalScope: string }) => options.isGranted?.(input.approvalScope) ?? false,
      saveAuditEvent: () => undefined,
      listRunSteps: () => [],
      saveRunStep: () => undefined,
      listMembers: () => [],
    } as never,
    {
      requestApproval: (input) => {
        requested.push(input);
        return { id: `approval-${requested.length}` };
      },
    },
    {} as never,
    {} as never,
    { emit: () => undefined } as never,
    {} as never,
    new ApprovedRunScopeTracker(),
    undefined,
    () => ({}) as never,
    {
      review: async (input: unknown) => {
        reviewed.push(input);
        return { decision: 'approve', rationale: 'ok' };
      },
    },
  );
  const call = (invocation: Record<string, unknown>) =>
    service.invoke({
      organizationId: 'org-1',
      runId: 'run-1',
      memberId: 'agent-1',
      threadId: 'thread-1',
      toolCallId: 'tool-1',
      ...invocation,
    } as never);
  const shell = (command: string) =>
    call({ toolId: 'shell', action: 'execute', resourceType: 'shell', resourcePath: root, input: { command, cwd: root } });
  return { service, call, shell, requested, reviewed };
}

describe('approval for file writes', () => {
  let root = '';
  afterEach(() => rm(root, { recursive: true, force: true }));
  const calls: Record<string, Record<string, unknown>> = {
    write: { content: 'new' },
    edit: { oldString: 'old', newString: 'new' },
    multiedit: { edits: [{ oldString: 'old', newString: 'new' }] },
    download: { url: 'https://example.com/a.txt' },
  };
  const fileCall = (toolId: string, resourcePath: string) => ({
    toolId,
    action: 'write',
    resourceType: 'file',
    resourcePath,
    input: calls[toolId],
  });

  it('asks before every tool that writes a file, and leaves the file alone', async () => {
    root = await mkdtemp(join(tmpdir(), 'ujima-writes-'));
    await writeFile(join(root, 'a.txt'), 'old');
    const { call, requested } = engineerService({ root, policies: { requireApprovalForWrites: true } });
    for (const toolId of Object.keys(calls)) {
      const result = await call(fileCall(toolId, 'a.txt'));
      expect(result.output).toMatchObject({ status: 'waiting_for_approval' });
    }
    expect(requested).toHaveLength(4);
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('old');
  });

  it('does not ask when the setting is off, or for a goal file', async () => {
    root = await mkdtemp(join(tmpdir(), 'ujima-writes-'));
    const off = engineerService({ root, policies: { requireApprovalForWrites: false } });
    expect((await off.call(fileCall('write', 'a.txt'))).ok).toBe(true);
    const on = engineerService({ root, policies: { requireApprovalForWrites: true } });
    expect((await on.call(fileCall('write', '.ujima-goals/g/plan.md'))).ok).toBe(true);
    expect((await on.call(fileCall('write', '.ujima-goals/../b.txt'))).ok).toBe(false);
    await symlink(root, join(root, '.ujima-goals/g/link'));
    expect((await on.call(fileCall('write', '.ujima-goals/g/link/b.txt'))).ok).toBe(false);
    await rm(join(root, '.ujima-goals'), { recursive: true });
    await symlink(root, join(root, '.ujima-goals'));
    expect((await on.call(fileCall('write', '.ujima-goals/b.txt'))).ok).toBe(false);
  });

  it('defaults to off for a team that does not set it', async () => {
    root = await mkdtemp(join(tmpdir(), 'ujima-writes-'));
    expect((await engineerService({ root }).call(fileCall('write', 'a.txt'))).ok).toBe(true);
  });
});

describe('agent.manage approvals', () => {
  const manage = (input: Record<string, unknown>) => ({
    toolId: 'agent.manage',
    ...agentManageTool.toInvocation(input as never),
  });

  it('lets an agent look up agents without approval', async () => {
    const { call, requested } = engineerService({});
    for (const action of ['search_catalog', 'list']) {
      expect((await call(manage({ action }))).ok).toBe(true);
    }
    expect(requested).toEqual([]);
  });

  it('asks before it stops an agent, with a request that can be stored and covers only that agent', async () => {
    const { call, requested } = engineerService({});
    await call(manage({ action: 'kill', agent_id: 'a' }));
    await call(manage({ action: 'kill', agent_id: 'b' }));
    await call(manage({ action: 'retire', agent_id: 'a' }));
    for (const request of requested) {
      expect(ApprovalRequestSchema.shape.resourcePath.safeParse(request.resourcePath).success).toBe(true);
    }
    expect(new Set(requested.map((request) => request.approvalScope)).size).toBe(3);
  });
});

describe('ToolServiceImpl goal mode', () => {
  it('keeps human review when the workspace asks for it', async () => {
    const { shell, requested, reviewed } = engineerService({
      policies: { shellApprovalMode: 'always_review' },
      goalMode: true,
    });
    const result = await shell('printf ok');
    expect((result.output as { status: string }).status).toBe('waiting_for_approval');
    expect(requested).toHaveLength(1);
    expect(reviewed).toHaveLength(0);
  });

  it('asks before typing into a running job, but not before reading its output', async () => {
    const { call, requested } = engineerService({ policies: { shellApprovalMode: 'always_review' } });
    const job = (operation: string) =>
      call({
        toolId: 'shell',
        ...shellTool.toInvocation({ operation, job_id: 'j', input: 'rm -rf .' } as never),
      });
    await expect(job('read_output')).rejects.toThrow('Job j not found');
    expect(requested).toHaveLength(0);
    expect(((await job('send_input')).output as { status: string }).status).toBe('waiting_for_approval');
    expect(requested[0]?.approvalScope).toContain('rm -rf .');
  });

  it('uses auto-review approval instead of creating a human approval', async () => {
    let approvals = 0;
    let modelResolves = 0;
    let reviews = 0;
    const team = loadAgentTeam({
      name: 'Auto Review Org',
      workspace: { root: process.cwd() },
      policies: { shellApprovalMode: 'auto_review' },
      providers: { openai: { kind: 'openai', defaultModel: 'gpt-5.4', models: ['gpt-5.4'] } },
      roles: [{
        name: 'engineer',
        title: 'Engineer',
        instructions: 'Build.',
        provider: 'openai',
        model: 'gpt-5.4',
        workspaceScopes: ['.'],
        tools: ['shell'],
        channels: ['general'],
      }],
      agents: [{ name: 'Agent', roleName: 'engineer' }],
      channels: [{ name: 'general', kind: 'general', topic: 'General' }],
    } as Record<string, unknown>);
    const store = createTeamStore();
    store.setTeam(team, 'org-1');

    const service = new ToolServiceImpl(
      store,
      {
        getRun: () => ({ id: 'run-1', threadId: 'thread-1', status: 'running' }),
        getOrganization: () => ({ id: 'org-1', workspace: { root: process.cwd() } }),
        getWorkspaceMember: () => null,
        saveWorkspaceMember: (workspaceMember: unknown) => workspaceMember,
        getMember: () => ({
          id: 'agent-1',
          organizationId: 'org-1',
          kind: 'agent',
          roleName: 'engineer',
          name: 'Agent',
          shellApprovalMode: 'auto_review',
        }),
        getLatestHumanMessageInThread: () => null,
        hasApprovalGrant: () => false,
        saveAuditEvent: () => undefined,
        listRunSteps: () => [],
        saveRunStep: () => undefined,
      } as never,
      { requestApproval: () => { approvals++; return { id: 'approval-1' }; } },
      {} as never,
      {} as never,
      { emit: () => undefined } as never,
      {} as never,
      new ApprovedRunScopeTracker(),
      undefined,
      () => {
        modelResolves++;
        return {} as never;
      },
      {
        review: async () => {
          reviews++;
          return { decision: 'approve', rationale: 'safe test command' };
        },
      },
    );

    const result = await service.invoke({
      organizationId: 'org-1',
      runId: 'run-1',
      memberId: 'agent-1',
      threadId: 'thread-1',
      toolCallId: 'tool-1',
      toolId: 'shell',
      action: 'execute',
      resourceType: 'shell',
      resourcePath: process.cwd(),
      input: { command: 'printf ok', cwd: process.cwd() },
    });

    expect(result.ok).toBe(true);
    expect(approvals).toBe(0);
    expect(modelResolves).toBe(1);
    expect(reviews).toBe(1);
  });

  it('does not approval-gate trusted goal tools in goal mode', async () => {
    let approvals = 0;
    let updates = 0;
    const team = loadAgentTeam({
      name: 'Goal Org',
      workspace: { root: process.cwd() },
      providers: { openai: { kind: 'openai', defaultModel: 'gpt-5.4', models: ['gpt-5.4'] } },
      roles: [{
        name: 'planner',
        title: 'Planner',
        instructions: 'Plan.',
        provider: 'openai',
        model: 'gpt-5.4',
        workspaceScopes: ['.'],
        tools: ['goal.task.update'],
        channels: ['general'],
      }],
      agents: [],
      channels: [{ name: 'general', kind: 'general', topic: 'General' }],
    } as Record<string, unknown>);
    const store = createTeamStore();
    store.setTeam(team, 'org-1');

    const service = new ToolServiceImpl(
      store,
      {
        getRun: () => ({ id: 'run-1', threadId: 'thread-1', status: 'running' }),
        getMember: () => ({ id: 'agent-1', organizationId: 'org-1', kind: 'agent', roleName: 'planner', name: 'Planner' }),
        getLatestHumanMessageInThread: () => ({ metadata: { goalMode: true } }),
        saveAuditEvent: () => undefined,
        listRunSteps: () => [],
        saveRunStep: () => undefined,
      } as never,
      { requestApproval: () => { approvals++; return { id: 'approval-1' }; } },
      {} as never,
      {
        updateTask: () => {
          updates++;
          return { status: 'completed', task: { id: 'task-1' } };
        },
      } as never,
      { emit: () => undefined } as never,
      {} as never,
      new ApprovedRunScopeTracker(),
    );

    const result = await service.invoke({
      organizationId: 'org-1',
      runId: 'run-1',
      memberId: 'agent-1',
      threadId: 'thread-1',
      toolCallId: 'tool-1',
      toolId: 'goal.task.update',
      action: 'update',
      resourceType: 'goal_task',
      resourcePath: 'task-1',
      input: { task_id: 'task-1', status: 'completed' },
      bypassPermission: true,
    });

    expect(result.ok).toBe(true);
    expect(approvals).toBe(0);
    expect(updates).toBe(1);
  });

  it('persists full tool output for next-turn replay', async () => {
    let savedStep: { output?: unknown } | undefined;
    const body = 'x'.repeat(8_000);
    const team = loadAgentTeam({
      name: 'Replay Org',
      workspace: { root: process.cwd() },
      providers: { openai: { kind: 'openai', defaultModel: 'gpt-5.4', models: ['gpt-5.4'] } },
      roles: [{
        name: 'engineer',
        title: 'Engineer',
        instructions: 'Read.',
        provider: 'openai',
        model: 'gpt-5.4',
        workspaceScopes: ['.'],
        tools: ['channel.read'],
        channels: ['general'],
      }],
      agents: [{ name: 'Agent', roleName: 'engineer' }],
      channels: [{ name: 'general', kind: 'general', topic: 'General' }],
    } as Record<string, unknown>);
    const store = createTeamStore();
    store.setTeam(team, 'org-1');

    const service = new ToolServiceImpl(
      store,
      {
        getRun: () => ({ id: 'run-1', threadId: 'general', status: 'running' }),
        getMember: () => ({ id: 'agent-1', organizationId: 'org-1', kind: 'agent', roleName: 'engineer', name: 'Agent' }),
        getLatestHumanMessageInThread: () => null,
        saveAuditEvent: () => undefined,
        listRunSteps: () => [],
        saveRunStep: (step: unknown) => { savedStep = step as { output?: unknown }; return step; },
      } as never,
      { requestApproval: () => ({ id: 'approval-1' }) },
      {
        readChannel: () => ({
          data: [{ id: 'msg-1', content: body }],
        }),
      } as never,
      {} as never,
      { emit: () => undefined } as never,
      {} as never,
      new ApprovedRunScopeTracker(),
    );

    const result = await service.invoke({
      organizationId: 'org-1',
      runId: 'run-1',
      memberId: 'agent-1',
      threadId: 'general',
      toolCallId: 'tool-1',
      toolId: 'channel.read',
      action: 'read',
      resourceType: 'message',
      resourcePath: 'general',
      input: { channel_id: 'general', limit: 1 },
      bypassPermission: true,
    });

    expect(result.ok).toBe(true);
    expect(JSON.stringify(savedStep?.output)).toContain(body);
    expect(JSON.stringify(savedStep?.output)).not.toContain('[truncated]');
  });

  it('tells the whole workspace when a background command starts and ends', async () => {
    const store = createTeamStore();
    store.setTeam(
      loadAgentTeam({
        name: 'Background Org',
        workspace: { root: process.cwd() },
        roles: [{
          name: 'engineer',
          title: 'Engineer',
          instructions: 'Build.',
          workspaceScopes: ['.'],
          tools: ['shell'],
        }],
        agents: [{ name: 'Agent', roleName: 'engineer' }],
      } as Record<string, unknown>),
      'org-1',
    );
    const run = { id: 'run-jobs', organizationId: 'org-1', status: 'running' };
    const updates: { payload: unknown; rooms: string[] }[] = [];
    const service = new ToolServiceImpl(
      store,
      {
        getRun: () => run,
        getOrganization: () => ({ id: 'org-1', workspace: { root: process.cwd() } }),
        getWorkspaceMember: () => null,
        saveWorkspaceMember: (workspaceMember: unknown) => workspaceMember,
        getMember: () => ({ id: 'agent-1', organizationId: 'org-1', kind: 'agent', roleName: 'engineer', name: 'Agent' }),
        getLatestHumanMessageInThread: () => null,
        saveAuditEvent: () => undefined,
        listRunSteps: () => [],
        saveRunStep: () => undefined,
      } as never,
      { requestApproval: () => ({ id: 'approval-1' }) },
      {} as never,
      {} as never,
      {
        emit: (event: string, payload: unknown, rooms: string[]) => {
          if (event === SocketEventNames.runUpdated) updates.push({ payload, rooms });
        },
      } as never,
      {} as never,
      new ApprovedRunScopeTracker(),
    );

    await service.invoke({
      organizationId: 'org-1',
      runId: run.id,
      memberId: 'agent-1',
      toolCallId: 'tool-1',
      toolId: 'shell',
      action: 'execute',
      resourceType: 'shell',
      resourcePath: process.cwd(),
      input: { command: process.execPath, args: ['-e', ''], cwd: process.cwd(), background: true },
      bypassPermission: true,
    });

    await vi.waitFor(() => expect(updates).toHaveLength(2), 5_000);
    for (const update of updates) {
      expect(update.payload).toEqual({ organizationId: 'org-1', run });
      expect(update.rooms).toContain(orgRoom('org-1'));
    }
  });
});

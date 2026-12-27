import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { getRolePreset } from '@ujima/framework';
import { createServiceStack, type ServiceStack } from './helpers/service-stack.js';

let stack: ServiceStack;

afterEach(() => rm(stack.root, { recursive: true, force: true }));

/** The request the dashboard sends for a role from the library. */
function addPresetAgent(presetName: string) {
  const preset = getRolePreset(presetName)!;
  return stack.services.settings.addMember({
    organizationId: stack.organizationId,
    name: 'Quinn',
    kind: 'agent',
    roleName: preset.name,
    llm: 'local',
    model: 'mock',
    role: { ...preset, id: preset.name, kind: 'agent' },
  });
}

function invoke(memberId: string, toolId: string, input: Record<string, unknown>, resourcePath?: string) {
  return stack.services.tools.invoke({
    organizationId: stack.organizationId,
    runId: `run-${memberId}`,
    memberId,
    toolCallId: `call-${toolId}`,
    toolId,
    action: toolId === 'view' ? 'read' : 'execute',
    resourceType: toolId === 'view' ? 'file' : toolId === 'shell' ? 'shell' : 'mcp',
    resourcePath,
    input,
    // The path taken after a human approved the call.
    bypassPermission: true,
  });
}

it('gives an agent from a preset role, and a temporary copy of it, the project folder', async () => {
  stack = await createServiceStack({ 'frontend-alice': {} as never });
  await writeFile(join(stack.root, 'notes.txt'), 'hello from the project');
  // Unlike an engineer, a reviewer gets no folder by default from the config migration.
  const agent = addPresetAgent('code-reviewer');

  const created = await invoke('frontend-alice', 'agent.manage', { action: 'create', source: agent.id });
  const copyId = (created.output as { result: { agent_id: string } }).result.agent_id;

  for (const memberId of [agent.id, copyId]) {
    const viewed = await invoke(memberId, 'view', {}, 'notes.txt');
    const shell = await invoke(memberId, 'shell', { command: 'cat', args: ['notes.txt'] });
    expect(JSON.stringify(viewed.output)).toContain('hello from the project');
    expect(JSON.stringify(shell.output)).toContain('hello from the project');
  }
});

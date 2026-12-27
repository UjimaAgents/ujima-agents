import { describe, expect, it } from 'vitest';
import { TOOL_REGISTRY, type ToolEntry } from '@ujima/shared';
import { buildAgentSystemPrompt, createAgent, defineRole } from '@ujima/framework';
import {
  buildCacheableSystem,
  buildWakeContextMessages,
} from './system-prompt-builder.js';
import { resolveWakeReplyPolicy } from './wake-reply-policy.js';
import { DELEGATE_TURN_USER_MESSAGE } from './delegate-turn.js';
import { GOAL_MODE_INACTIVE_SYSTEM_PROMPT, GOAL_MODE_SYSTEM_PROMPT } from '../services/goal-mode-prompt.js';
import { HEARTBEAT_SYSTEM_PROMPT, SELF_IMPROVEMENT_SYSTEM_PROMPT } from '../services/heartbeat-prompt.js';

// Bet 1 — cache-stability CI lint. The system prompt now has a
// promise: per (member, channel) the cacheable prefix is BYTE-
// IDENTICAL across wake reasons. These tests are the load-bearing
// guard against a future refactor pushing a wakeReason-dependent
// line back into the system string.

const FIXED_BASE = `You are Layla Lane, an employee of Acme.
Role: Senior PM. Personality: direct.

Members:
- Phoebe Parker (qa-engineer)

Channels:
- general
`;

describe('buildCacheableSystem — cache stability invariants', () => {
  it('produces byte-identical system across two calls with the same inputs', () => {
    const a = buildCacheableSystem({ baseSystem: FIXED_BASE });
    const b = buildCacheableSystem({ baseSystem: FIXED_BASE });
    expect(a).toBe(b);
  });

  // Procedures-as-Culture (docs/procedures-as-culture.md "Zone 1 ordering").
  it('hoists lawText above procedures', () => {
    const system = buildCacheableSystem({
      baseSystem: FIXED_BASE,
      lawText: 'LAW (do not violate): Never share customer data.',
      proceduresText: 'Workspace Culture — applies to everyone.',
    });
    const lawIdx = system.indexOf('LAW (do not violate)');
    const cultureIdx = system.indexOf('Workspace Culture');
    expect(lawIdx).toBeGreaterThan(-1);
    expect(cultureIdx).toBeGreaterThan(-1);
    expect(lawIdx).toBeLessThan(cultureIdx);
  });
});

describe('buildCacheableSystem guidance gates', () => {
  it('loads memory and procedure guidance for the underscore names sent to the model', () => {
    const system = buildCacheableSystem({
      baseSystem: FIXED_BASE,
      availableToolIds: ['memory_write', 'memory_recall', 'procedure'],
    });
    expect(system).toContain('## Memory');
    expect(system).toContain('## Procedures');
  });

  it('leaves the guidance out when the agent has neither tool', () => {
    const system = buildCacheableSystem({ baseSystem: FIXED_BASE, availableToolIds: ['view'] });
    expect(system).not.toContain('## Memory');
    expect(system).not.toContain('## Procedures');
  });
});

describe('buildWakeContextMessages — per-wake additions (NOT part of cacheable prefix)', () => {
  it('emits wake context ephemerally instead of persisted system rows', () => {
    const out = buildWakeContextMessages({
      wakeReason: 'mention',
      modelIdString: 'gemini-3.1-pro',
      isMirrorFragile: true,
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.role).toBe('user');
    const text = String(out[0]?.content ?? '');
    expect(text).toContain('Current Date & Time');
    expect(text).toContain('anti-mirror');
    expect(text).toContain('Timezone');
  });
});

describe('tool names in prompt text', () => {
  it('names only tools that exist', () => {
    const active = Object.values(TOOL_REGISTRY as Record<string, ToolEntry>)
      .filter((tool) => tool.status === 'active')
      .map((tool) => tool.id);
    const system = (threadId: string, dmPeerIsAgent = false) =>
      buildCacheableSystem({
        baseSystem: buildAgentSystemPrompt(
          '.', 'Acme', 'ada', 'Ada', threadId, createAgent('ada', 'engineer', 'direct'),
          defineRole({ name: 'engineer', title: 'Engineer', instructions: 'Build.' }),
          [], [], [], { reportsTo: {} },
          [{ commandName: 'define-goal', description: 'Define a goal.', skillPath: 'SKILL.md' }] as never,
        ),
        availableToolIds: active,
        baseScaffold: resolveWakeReplyPolicy({ threadId, dmPeerIsAgent }).scaffoldBlock,
      });
    const text = [
      system('general'),
      system('dm:ada:owner'),
      system('dm:ada:bob', true),
      DELEGATE_TURN_USER_MESSAGE,
      GOAL_MODE_SYSTEM_PROMPT,
      GOAL_MODE_INACTIVE_SYSTEM_PROMPT,
      HEARTBEAT_SYSTEM_PROMPT,
      SELF_IMPROVEMENT_SYSTEM_PROMPT,
    ].join('\n');

    const named = new Set(
      text.match(/\b(?:(?:agent|channel|goal|memory|procedure|question|self|skill|workflow)\.[a-z_]+(?:\.[a-z_]+)*|job_(?:output|kill))/g),
    );
    expect([...named].filter((id) => !active.includes(id))).toEqual([]);
    expect(named).toContain('channel.reply');
  });
});

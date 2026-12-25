import { z } from 'zod';

export const MCPTransport = z.enum(['stdio', 'sse', 'http-streamable']);
export type MCPTransport = z.infer<typeof MCPTransport>;

export const MCPIsolation = z.enum(['shared', 'per-agent']);
export type MCPIsolation = z.infer<typeof MCPIsolation>;

export const MCPDef = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string().default('0.0.0'),
  description: z.string().default(''),
  category: z.string().default('general'),
  transport: MCPTransport.default('stdio'),
  command: z.string().optional(),
  args: z.array(z.string()).default([]),
  env: z.record(z.string()).default({}),
  headers: z.record(z.string()).optional(),
  url: z.string().optional(),
  /**
   * `shared` (default): one MCP process per `id`, reused across agents.
   * `per-agent`: pool spawns a dedicated process per (id, agentId). Use for
   * stateful MCPs where two agents sharing the same session would step on
   * each other's state — browsers (Playwright), desktop automation, long-
   * running REPLs.
   */
  isolation: MCPIsolation.default('shared'),
});
export type MCPDef = z.infer<typeof MCPDef>;

export const AuditRecord = z.object({
  event_id: z.string(),
  event_type: z.enum([
    'tool_call',
    'permission_check',
    'event_published',
    'escalation',
    'spawn',
    'exit',
    'kill',
  ]),
  agent_id: z.string(),
  task_id: z.string(),
  session_id: z.string(),
  tool_name: z.string().optional(),
  tool_input: z.unknown().optional(),
  tool_output: z.unknown().optional(),
  allowed: z.boolean(),
  block_reason: z.string().optional(),
  tokens_used: z.number().optional(),
  duration_ms: z.number().optional(),
  created_at: z.string(),
});
export type AuditRecord = z.infer<typeof AuditRecord>;

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import type * as ClaudeAgentSdkModule from '@anthropic-ai/claude-agent-sdk';
import type {
  query,
  Options as ClaudeCodeSdkOptions,
} from '@anthropic-ai/claude-agent-sdk';
import type {
  LanguageModelV2CallOptions,
  LanguageModelV2Content,
  LanguageModelV2Prompt,
  LanguageModelV2StreamPart,
  LanguageModelV2Usage,
} from '@ai-sdk/provider';
import type { LanguageModel } from 'ai';
import { z } from 'zod';
import { LLMError, type LLMErrorCode } from './types.js';

export type ClaudeCodeToolExecutor = (
  toolName: string,
  args: Record<string, unknown>,
  toolCallId: string,
) => Promise<unknown>;

export interface ClaudeCodeModelOptions {
  modelId: string;
  cwd?: string;
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | 'extra_high';
  toolExecutor?: ClaudeCodeToolExecutor;
  queryImpl?: typeof query;
}

type ClaudeAgentSdk = typeof ClaudeAgentSdkModule;

function loadClaudeAgentSdk(): Promise<ClaudeAgentSdk> {
  return import('@anthropic-ai/claude-agent-sdk');
}

/**
 * The user's own `claude` program. The SDK can bring a copy, but that adds about
 * 240 MB to every install, and signing in already needs the installed one.
 * A daemon started at login has a short PATH, so the usual folders are added.
 */
export function findClaudeCodeExecutable(
  folders = [
    ...(process.env.PATH ?? '').split(delimiter),
    join(homedir(), '.local', 'bin'),
    dirname(process.execPath),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ],
): string {
  const programs = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const found = folders
    .filter(Boolean)
    .flatMap((folder) => programs.map((program) => join(folder, program)))
    .filter((path) => existsSync(path))
    .map((path) => (path.endsWith('.cmd') ? npmLauncherTarget(path) : path))
    .find((path) => path !== undefined && existsSync(path));
  if (found) return found;
  throw new LLMError(
    'bad_config',
    'Claude Code is not installed on this computer. Install it from https://code.claude.com/docs, run "claude auth login", then retry.',
  );
}

/** npm on Windows installs a `.cmd` launcher, which cannot be started without a shell. */
function npmLauncherTarget(launcher: string): string | undefined {
  const target = /%~?dp0%?\\([^"]*claude-code[^"]*)"/.exec(readFileSync(launcher, 'utf8'))?.[1];
  return target && join(dirname(launcher), ...target.split('\\'));
}

interface RawMessage {
  type?: string;
  subtype?: string;
  event?: unknown;
  message?: { id?: unknown; content?: unknown; [key: string]: unknown };
  tool_use_result?: unknown;
  usage?: unknown;
  result?: string;
  is_error?: boolean;
  error?: string;
  errors?: string[];
}

const MCP_SERVER_NAME = 'ujima';
const MCP_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return stringify(value);
  return value.map((part) => {
    const record = asRecord(part);
    if (!record) return stringify(part);
    if (record.type === 'text' || record.type === 'reasoning') return String(record.text ?? '');
    if (record.type === 'tool-call') {
      return `[tool call ${String(record.toolName)}: ${stringify(record.input)}]`;
    }
    if (record.type === 'tool-result') {
      return `[tool result ${String(record.toolName)}: ${stringify(record.output)}]`;
    }
    return `[${String(record.type ?? 'content')}]`;
  }).filter(Boolean).join('\n');
}

function promptParts(prompt: LanguageModelV2Prompt): { system?: string; prompt: string } {
  const system: string[] = [];
  const transcript: string[] = [];
  for (const message of prompt) {
    if (message.role === 'system') {
      system.push(message.content);
      continue;
    }
    transcript.push(`${message.role.toUpperCase()}:\n${contentText(message.content)}`);
  }
  return {
    system: system.length > 0 ? system.join('\n\n') : undefined,
    prompt: transcript.join('\n\n') || 'Respond to the user.',
  };
}

function schemaType(schema: Record<string, unknown> | undefined): z.ZodTypeAny {
  if (!schema) return z.unknown();
  const type = schema.type;
  let result: z.ZodTypeAny;
  if (Array.isArray(schema.enum) && schema.enum.every((value) => typeof value === 'string')) {
    const values = schema.enum as string[];
    result = values.length > 0 ? z.enum(values as [string, ...string[]]) : z.string();
  } else if (type === 'string') result = z.string();
  else if (type === 'number' || type === 'integer') result = z.number();
  else if (type === 'boolean') result = z.boolean();
  else if (type === 'array') result = z.array(schemaType(asRecord(schema.items) ?? undefined));
  else if (type === 'object' || schema.properties) result = z.record(z.string(), z.unknown());
  else result = z.unknown();

  if (typeof schema.description === 'string') result = result.describe(schema.description);
  if (schema.nullable === true) result = result.nullable();
  return result;
}

function schemaShape(inputSchema: unknown): Record<string, z.ZodTypeAny> {
  const schema = asRecord(inputSchema);
  const properties = asRecord(schema?.properties);
  if (!properties) return {};
  const required = new Set(Array.isArray(schema?.required) ? schema.required.filter((value): value is string => typeof value === 'string') : []);
  return Object.fromEntries(Object.entries(properties).map(([name, value]) => {
    const field = schemaType(asRecord(value) ?? undefined);
    return [name, required.has(name) ? field : field.optional()];
  }));
}

function toolNameFromSdk(name: string): string {
  return name.startsWith(MCP_TOOL_PREFIX) ? name.slice(MCP_TOOL_PREFIX.length) : name;
}

function buildMcpServer(
  tools: NonNullable<LanguageModelV2CallOptions['tools']>,
  executor: ClaudeCodeToolExecutor,
  sdk: ClaudeAgentSdk,
) {
  interface FunctionTool { type: 'function'; name: string; description?: string; inputSchema: unknown }
  type SdkToolFactory = (
    name: string,
    description: string,
    inputSchema: Record<string, z.ZodTypeAny>,
    handler: (args: Record<string, unknown>, extra: unknown) => Promise<unknown>,
    extras?: { alwaysLoad?: boolean },
  ) => unknown;
  const makeSdkTool = sdk.tool as unknown as SdkToolFactory;
  const definitions = (tools.filter((item) => item.type === 'function') as FunctionTool[]).map((item) => makeSdkTool(
      item.name,
      item.description ?? item.name,
      schemaShape(item.inputSchema),
      async (args, extra) => {
        const extraRecord = asRecord(extra);
        const toolCallId = typeof extraRecord?.toolUseId === 'string'
          ? extraRecord.toolUseId
          : `${item.name}-${Date.now()}`;
        try {
          const result = await executor(item.name, asRecord(args) ?? {}, toolCallId);
          return { content: [{ type: 'text' as const, text: stringify(result) }] };
        } catch (error) {
          return {
            isError: true,
            content: [{
              type: 'text' as const,
              text: error instanceof Error ? error.message : String(error),
            }],
          };
        }
      },
      { alwaysLoad: true },
    ));

  return definitions.length > 0
    ? sdk.createSdkMcpServer({ name: MCP_SERVER_NAME, version: '1.0.0', alwaysLoad: true, tools: definitions as never })
    : undefined;
}

function usageFrom(value: unknown): LanguageModelV2Usage {
  const usage = asRecord(value) ?? {};
  const outputTokens = Number(usage.output_tokens ?? usage.outputTokens ?? 0);
  const cachedInputTokens = Number(usage.cache_read_input_tokens ?? usage.cachedInputTokens ?? 0);
  // Anthropic's input_tokens leaves out what was read from or written to the cache.
  const inputTokens = usage.input_tokens === undefined
    ? Number(usage.inputTokens ?? 0)
    : Number(usage.input_tokens) + cachedInputTokens + Number(usage.cache_creation_input_tokens ?? 0);
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    ...(cachedInputTokens > 0 ? { cachedInputTokens } : {}),
  };
}

/** What a run has sent so far, needed to turn the next SDK message into stream parts. */
interface StreamState {
  toolNames: Map<string, string>;
  /** Messages whose text already went out as partial events; the full copy follows them. */
  streamedMessages: Set<unknown>;
  /** Text and thinking blocks still being streamed, by block index. */
  openBlocks: Map<unknown, { type: 'text' | 'reasoning'; id: string }>;
  blockCount: number;
}

function toolResultParts(value: unknown, state: StreamState): LanguageModelV2StreamPart[] {
  const result = asRecord(value);
  const toolCallId = String(result?.tool_use_id ?? result?.toolUseId ?? '');
  if (!result || !toolCallId) return [];
  return [{
    type: 'tool-result',
    toolCallId,
    toolName: state.toolNames.get(toolCallId) ?? toolNameFromSdk(String(result.tool_name ?? 'tool')),
    result: result.content ?? result.output ?? result,
    ...(result.is_error === true ? { isError: true } : {}),
    providerExecuted: true,
  }];
}

function deltaParts(index: unknown, delta: Record<string, unknown> | null, state: StreamState): LanguageModelV2StreamPart[] {
  const text = delta?.text ?? delta?.thinking;
  if (typeof text !== 'string' || !text) return [];
  const open = state.openBlocks.get(index);
  if (open) return [{ type: `${open.type}-delta`, id: open.id, delta: text }];
  const type = delta?.text === undefined ? 'reasoning' : 'text';
  const id = `${type}-${state.blockCount++}`;
  state.openBlocks.set(index, { type, id });
  return [{ type: `${type}-start`, id }, { type: `${type}-delta`, id, delta: text }];
}

function endParts(index: unknown, state: StreamState): LanguageModelV2StreamPart[] {
  const open = state.openBlocks.get(index);
  state.openBlocks.delete(index);
  return open ? [{ type: `${open.type}-end`, id: open.id }] : [];
}

function partialEventParts(value: unknown, state: StreamState): LanguageModelV2StreamPart[] {
  const event = asRecord(value);
  if (event?.type === 'message_start') state.streamedMessages.add(asRecord(event.message)?.id);
  if (event?.type === 'content_block_delta') return deltaParts(event.index, asRecord(event.delta), state);
  if (event?.type === 'content_block_stop') return endParts(event.index, state);
  return [];
}

// The SDK reports assistant-level failures as a short enum string
// (`authentication_failed`, `rate_limit`, ...). Map the ones users can act on
// to LLMError codes so the run surface can show actionable copy.
const CLAUDE_CODE_ERROR_CODES: Record<string, LLMErrorCode> = {
  authentication_failed: 'auth',
  billing_error: 'no_credit',
  rate_limit: 'rate_limited',
  model_not_found: 'model_not_found',
};

export function claudeCodeAssistantError(error: string, reason = ''): Error {
  const code = CLAUDE_CODE_ERROR_CODES[error];
  const message = `Claude Code ${error}${reason ? `: ${reason}` : ''}`;
  return code ? new LLMError(code, message) : new Error(message);
}

function messageParts(message: RawMessage, state: StreamState): LanguageModelV2StreamPart[] {
  const blocks = (Array.isArray(message.message?.content) ? message.message.content : []).map(asRecord);
  switch (message.type) {
    case 'stream_event':
      return partialEventParts(message.event, state);
    case 'assistant': {
      if (message.error) {
        throw claudeCodeAssistantError(message.error, blocks.map((block) => block?.text ?? '').join('\n').trim());
      }
      const alreadyStreamed = state.streamedMessages.has(message.message?.id);
      return blocks.flatMap((block): LanguageModelV2StreamPart[] => {
        if (block?.type === 'text' || block?.type === 'thinking') {
          return alreadyStreamed ? [] : [...deltaParts('full', block, state), ...endParts('full', state)];
        }
        if (block?.type === 'tool_use') {
          const toolCallId = String(block.id);
          const toolName = toolNameFromSdk(String(block.name));
          state.toolNames.set(toolCallId, toolName);
          return [{ type: 'tool-call', toolCallId, toolName, input: stringify(block.input ?? {}), providerExecuted: true }];
        }
        return block?.type === 'tool_result' ? toolResultParts(block, state) : [];
      });
    }
    case 'user':
      if (blocks.length === 0) return toolResultParts(message.tool_use_result, state);
      return blocks.filter((block) => block?.type === 'tool_result').flatMap((block) => toolResultParts(block, state));
    case 'result':
      if (message.is_error) {
        throw new Error(message.errors?.join('\n') || message.result || message.error || 'Claude Code query failed');
      }
      return [
        ...[...state.openBlocks.keys()].flatMap((index) => endParts(index, state)),
        { type: 'finish', finishReason: 'stop', usage: usageFrom(message.usage) },
      ];
    default:
      return [];
  }
}

function claudeEnvironment(): Record<string, string | undefined> {
  const env = { ...process.env };
  const configuredHome = process.env.CLAUDE_CODE_HOME?.trim();
  if (configuredHome) {
    env.CLAUDE_CONFIG_DIR = configuredHome;
  }
  return env;
}

function effortForSdk(effort: ClaudeCodeModelOptions['reasoningEffort']): ClaudeCodeSdkOptions['effort'] | undefined {
  if (!effort || effort === 'none') return undefined;
  return (effort === 'extra_high' ? 'xhigh' : effort) as ClaudeCodeSdkOptions['effort'];
}

/** Runs one query and yields its parts as they arrive, ending with `finish`. */
async function* runQuery(
  options: ClaudeCodeModelOptions,
  params: LanguageModelV2CallOptions,
  abortController: AbortController,
  includePartialMessages: boolean,
): AsyncGenerator<LanguageModelV2StreamPart, void> {
  const executable = options.queryImpl ? undefined : findClaudeCodeExecutable();
  const parts = promptParts(params.prompt);
  const sdk = await loadClaudeAgentSdk();
  const onAbort = () => abortController.abort();
  if (params.abortSignal?.aborted) abortController.abort();
  else params.abortSignal?.addEventListener('abort', onAbort, { once: true });

  const mcpServer = options.toolExecutor && params.tools
    ? buildMcpServer(params.tools, options.toolExecutor, sdk)
    : undefined;
  const mcpToolNames = (params.tools ?? [])
    .filter((item): item is Extract<typeof item, { type: 'function' }> => item.type === 'function')
    .map((item) => `${MCP_TOOL_PREFIX}${item.name}`);
  const sdkOptions: ClaudeCodeSdkOptions = {
    model: options.modelId,
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(parts.system ? { systemPrompt: parts.system } : {}),
    ...(effortForSdk(options.reasoningEffort) ? { effort: effortForSdk(options.reasoningEffort) } : {}),
    includePartialMessages,
    // The agent's instructions come from Ujima. Without these two, the owner's
    // personal Claude settings (hooks, CLAUDE.md, permissions) would apply to
    // every agent, and each turn would land in their Claude session history.
    settingSources: [],
    persistSession: false,
    abortController,
    env: claudeEnvironment(),
    pathToClaudeCodeExecutable: executable,
    tools: [],
    allowedTools: mcpToolNames,
    strictMcpConfig: true,
    ...(mcpServer ? { mcpServers: { [MCP_SERVER_NAME]: mcpServer } } : {}),
    permissionMode: 'bypassPermissions',
    allowDangerouslySkipPermissions: true,
    maxTurns: 100,
  };

  try {
    const state: StreamState = {
      toolNames: new Map(),
      streamedMessages: new Set(),
      openBlocks: new Map(),
      blockCount: 0,
    };
    const run = (options.queryImpl ?? sdk.query)({ prompt: parts.prompt, options: sdkOptions });
    for await (const message of run as AsyncIterable<RawMessage>) yield* messageParts(message, state);
  } finally {
    params.abortSignal?.removeEventListener('abort', onAbort);
  }
}

function runError(error: unknown, signal: AbortSignal | undefined): Error {
  if (signal?.aborted) return new DOMException('Aborted', 'AbortError');
  if (error instanceof LLMError) return error;
  return new Error(`Claude Code error: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
}

export function createClaudeCodeModel(options: ClaudeCodeModelOptions): LanguageModel {
  const model = {
    specificationVersion: 'v2' as const,
    provider: 'anthropic.claude-code',
    modelId: options.modelId,
    supportedUrls: {},
    __claudeCodeOptions: options,

    async doGenerate(params: LanguageModelV2CallOptions) {
      const content: LanguageModelV2Content[] = [];
      let usage = usageFrom(undefined);
      try {
        for await (const part of runQuery(options, params, new AbortController(), false)) {
          if (part.type === 'text-delta') content.push({ type: 'text', text: part.delta });
          else if (part.type === 'reasoning-delta') content.push({ type: 'reasoning', text: part.delta });
          else if (part.type === 'tool-call' || part.type === 'tool-result') content.push(part);
          else if (part.type === 'finish') usage = part.usage;
        }
      } catch (error) {
        throw runError(error, params.abortSignal);
      }
      return {
        content,
        finishReason: 'stop' as const,
        usage,
        warnings: [],
        request: { body: { model: options.modelId } },
        response: { modelId: options.modelId, timestamp: new Date() },
      };
    },

    async doStream(params: LanguageModelV2CallOptions) {
      const abortController = new AbortController();
      const parts = runQuery(options, params, abortController, true);
      const stream = new ReadableStream<LanguageModelV2StreamPart>({
        start(controller) {
          controller.enqueue({ type: 'stream-start', warnings: [] });
        },
        async pull(controller) {
          try {
            const next = await parts.next();
            if (next.done) controller.close();
            else controller.enqueue(next.value);
          } catch (error) {
            controller.enqueue({ type: 'error', error: runError(error, params.abortSignal) });
            controller.close();
          }
        },
        async cancel() {
          abortController.abort();
          await parts.return();
        },
      });
      return { stream, request: { body: { model: options.modelId } } };
    },
  };

  return model as unknown as LanguageModel;
}

export function configureClaudeCodeTools(
  model: LanguageModel,
  toolExecutor: ClaudeCodeToolExecutor,
): LanguageModel {
  const options = (model as LanguageModel & { __claudeCodeOptions?: ClaudeCodeModelOptions }).__claudeCodeOptions;
  return options ? createClaudeCodeModel({ ...options, toolExecutor }) : model;
}

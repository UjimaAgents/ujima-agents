import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import type { query, Options as ClaudeCodeSdkOptions, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type {
  LanguageModelV2CallOptions,
  LanguageModelV2Content,
  LanguageModelV2FilePart,
  LanguageModelV2FunctionTool,
  LanguageModelV2Message,
  LanguageModelV2Prompt,
  LanguageModelV2StreamPart,
  LanguageModelV2ToolResultPart,
  LanguageModelV2Usage,
} from '@ai-sdk/provider';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { LanguageModel } from 'ai';
import { LLMError, type LLMErrorCode } from './types.js';

export interface ClaudeCodeModelOptions {
  modelId: string;
  cwd?: string;
  /** `none` turns the thinking off. */
  reasoningEffort?: string;
  queryImpl?: typeof query;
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
  event?: unknown;
  message?: { id?: unknown; content?: unknown; [key: string]: unknown };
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

type PromptBlock = Exclude<SDKUserMessage['message']['content'], string>[number];

const VISIBLE_IMAGE = /^image\/(png|jpeg|gif|webp)$/;
const PLAIN_TEXT = /^text\/|^application\/(json|xml|yaml|x-yaml|javascript|sql)$/;

/** A picture or a document as Claude can see it, or a note that says what is missing. */
function fileBlock({ data, mediaType, filename }: LanguageModelV2FilePart): PromptBlock {
  const bytes = data instanceof URL ? undefined : typeof data === 'string' ? Buffer.from(data, 'base64') : Buffer.from(data);
  if (bytes && VISIBLE_IMAGE.test(mediaType)) {
    return { type: 'image', source: { type: 'base64', media_type: mediaType as 'image/png', data: bytes.toString('base64') } };
  }
  if (bytes && mediaType === 'application/pdf') {
    return { type: 'document', title: filename, source: { type: 'base64', media_type: mediaType, data: bytes.toString('base64') } };
  }
  if (bytes && PLAIN_TEXT.test(mediaType)) {
    return { type: 'document', title: filename, source: { type: 'text', media_type: 'text/plain', data: bytes.toString('utf8') } };
  }
  return { type: 'text', text: `[${filename ?? 'file'} (${mediaType}) cannot be shown to you]` };
}

/** One text for each message, so that Claude finds the start of a longer conversation in its cache. */
function messageBlocks(message: Exclude<LanguageModelV2Message, { role: 'system' }>): PromptBlock[] {
  const blocks: PromptBlock[] = [];
  let text = `${message.role.toUpperCase()}:`;
  const add = (line: string) => void (text += `${text && '\n'}${line}`);
  for (const part of message.content) {
    if (part.type === 'text' || part.type === 'reasoning') add(part.text);
    else if (part.type === 'tool-call') add(`[tool call ${part.toolName}: ${stringify(part.input)}]`);
    else if (part.type === 'tool-result') add(`[tool result ${part.toolName}: ${stringify(part.output)}]`);
    else {
      if (text) blocks.push({ type: 'text', text });
      blocks.push(fileBlock(part));
      text = '';
    }
  }
  return text ? [...blocks, { type: 'text', text }] : blocks;
}

function promptParts(prompt: LanguageModelV2Prompt): { system?: string; content: PromptBlock[] } {
  const system = prompt.flatMap((message) => (message.role === 'system' ? [message.content] : []));
  const content = prompt.flatMap((message) => (message.role === 'system' ? [] : messageBlocks(message)));
  return {
    system: system.length ? system.join('\n\n') : undefined,
    content: content.length ? content : [{ type: 'text', text: 'Respond to the user.' }],
  };
}

type ToolAnswer = CallToolResult['content'][number];

function answerParts(output: LanguageModelV2ToolResultPart['output']): ToolAnswer[] {
  if (output.type !== 'content') return [{ type: 'text', text: stringify(output.value) }];
  return output.value.map((part): ToolAnswer => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    if (VISIBLE_IMAGE.test(part.mediaType)) return { type: 'image', data: part.data, mimeType: part.mediaType };
    return { type: 'text', text: `[file (${part.mediaType}) cannot be shown to you]` };
  });
}

/**
 * What the tools answered, by id of the call, when the prompt goes on from the calls that a run waits for.
 * Messages that a person sent meanwhile come with the last answer: Claude Code reads nothing else before its next step.
 */
function toolAnswers(waiting: ReadonlySet<string>, prompt: LanguageModelV2Prompt): Map<string, CallToolResult> | undefined {
  const since = prompt.slice(prompt.map(({ role }) => role).lastIndexOf('assistant') + 1);
  const answers = new Map(
    since.flatMap((message) => (message.role === 'tool' ? message.content : [])).map(({ toolCallId, output }) => [
      toolCallId,
      { content: answerParts(output), isError: output.type.startsWith('error') },
    ]),
  );
  const last = answers.get([...waiting].at(-1) ?? '');
  if (!last || [...waiting].some((id) => !answers.has(id))) return undefined;
  const arrived = since.flatMap((message) => (message.role === 'user' ? messageBlocks(message) : []));
  if (arrived.length) {
    last.content.push(
      { type: 'text', text: 'New messages, sent while you worked:' },
      ...arrived.map((block): ToolAnswer => {
        if (block.type === 'text') return { type: 'text', text: block.text };
        if (block.type === 'image' && block.source.type === 'base64') {
          return { type: 'image', data: block.source.data, mimeType: block.source.media_type };
        }
        if (block.type === 'document' && block.source.type === 'text') return { type: 'text', text: block.source.data };
        return { type: 'text', text: '[a file that you can see in your next run]' };
      }),
    );
  }
  return answers;
}

function usageFrom(value: unknown): LanguageModelV2Usage {
  const usage = asRecord(value) ?? {};
  const outputTokens = Number(usage.output_tokens ?? 0);
  const cachedInputTokens = Number(usage.cache_read_input_tokens ?? 0);
  // Anthropic's input_tokens leaves out what was read from or written to the cache.
  const inputTokens = Number(usage.input_tokens ?? 0) + cachedInputTokens + Number(usage.cache_creation_input_tokens ?? 0);
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    ...(cachedInputTokens > 0 ? { cachedInputTokens } : {}),
  };
}

/** What a run has sent so far, needed to turn the next SDK message into stream parts. */
interface StreamState {
  /** Messages whose text already went out as partial events; the full copy follows them. */
  streamedMessages: Set<unknown>;
  /** Text and thinking blocks still being streamed, by block index. */
  openBlocks: Map<unknown, { type: 'text' | 'reasoning'; id: string }>;
  blockCount: number;
  /** Tokens of the current message. The ones in the result count all messages of the run. */
  usage?: Record<string, unknown>;
  /** Tool calls of the current step. */
  calls: Set<string>;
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

function finishParts(finishReason: 'stop' | 'tool-calls', usage: unknown, state: StreamState): LanguageModelV2StreamPart[] {
  return [
    ...[...state.openBlocks.keys()].flatMap((index) => endParts(index, state)),
    { type: 'finish', finishReason, usage: usageFrom(usage) },
  ];
}

function partialEventParts(value: unknown, state: StreamState): LanguageModelV2StreamPart[] {
  const event = asRecord(value);
  switch (event?.type) {
    case 'message_start': {
      const message = asRecord(event.message);
      state.streamedMessages.add(message?.id);
      state.usage = { ...asRecord(message?.usage) };
      return [];
    }
    case 'content_block_delta':
      return deltaParts(event.index, asRecord(event.delta), state);
    case 'content_block_stop':
      return endParts(event.index, state);
    case 'message_delta':
      state.usage = { ...state.usage, output_tokens: asRecord(event.usage)?.output_tokens };
      return [];
    case 'message_stop':
      return state.calls.size ? finishParts('tool-calls', state.usage, state) : [];
    default:
      return [];
  }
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
  switch (message.type) {
    case 'stream_event':
      return partialEventParts(message.event, state);
    case 'assistant': {
      const blocks = (Array.isArray(message.message?.content) ? message.message.content : []).map(asRecord);
      if (message.error) {
        throw claudeCodeAssistantError(message.error, blocks.map((block) => block?.text ?? '').join('\n').trim());
      }
      const alreadyStreamed = state.streamedMessages.has(message.message?.id);
      return blocks.flatMap((block): LanguageModelV2StreamPart[] => {
        if (block?.type === 'text' || block?.type === 'thinking') {
          return alreadyStreamed ? [] : [...deltaParts('full', block, state), ...endParts('full', state)];
        }
        if (block?.type !== 'tool_use') return [];
        const toolCallId = String(block.id);
        state.calls.add(toolCallId);
        const toolName = String(block.name).replace(MCP_TOOL_PREFIX, '');
        return [{ type: 'tool-call', toolCallId, toolName, input: stringify(block.input ?? {}) }];
      });
    }
    case 'result':
      if (message.is_error) {
        throw new Error(message.errors?.join('\n') || message.result || message.error || 'Claude Code query failed');
      }
      return finishParts('stop', state.usage ?? message.usage, state);
    default:
      return [];
  }
}

/** This provider stands for the subscription. A key in the environment would come first, and cost money. */
function claudeEnvironment(): Record<string, string | undefined> {
  const { ANTHROPIC_API_KEY: _key, ANTHROPIC_AUTH_TOKEN: _token, ...env } = process.env;
  const configuredHome = env.CLAUDE_CODE_HOME?.trim();
  return {
    ...env,
    // Else the program waits about 1.5 seconds before each run, and asks a model for a title that nobody sees.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ...(configuredHome ? { CLAUDE_CONFIG_DIR: configuredHome } : {}),
  };
}

function thinkingOptions(effort: ClaudeCodeModelOptions['reasoningEffort']): Pick<ClaudeCodeSdkOptions, 'effort' | 'thinking'> {
  // Some models always think. For them the low effort counts.
  if (effort === 'none') return { thinking: { type: 'disabled' }, effort: 'low' };
  return { thinking: { type: 'adaptive', display: 'summarized' }, ...(effort && { effort: effort as ClaudeCodeSdkOptions['effort'] }) };
}

/**
 * One run of the program. It goes on over all steps of an agent: a step ends when Claude calls tools, Ujima
 * runs them like those of every other model, and the next step brings the answers.
 */
class ClaudeCodeRun {
  private readonly abort = new AbortController();
  private readonly state: StreamState = { streamedMessages: new Set(), openBlocks: new Map(), blockCount: 0, calls: new Set() };
  private readonly answers = new Map<string, { promise: Promise<CallToolResult>; resolve: (answer: CallToolResult) => void }>();
  private query?: Pick<Query, 'interrupt'>;
  private messages?: AsyncIterator<RawMessage>;
  private failure?: Error;

  constructor(
    private readonly options: ClaudeCodeModelOptions,
    private readonly params: LanguageModelV2CallOptions,
  ) {}

  /** Takes the tool answers from the prompt. False when the prompt does not go on from this run. */
  resume(prompt: LanguageModelV2Prompt): boolean {
    const answers = toolAnswers(this.state.calls, prompt);
    if (!answers || this.abort.signal.aborted) return false;
    this.state.calls.clear();
    for (const [id, answer] of answers) this.answerTo(id).resolve(answer);
    return true;
  }

  async *step(signal: AbortSignal | undefined): AsyncGenerator<LanguageModelV2StreamPart, void> {
    if (signal?.aborted) this.close();
    signal?.addEventListener('abort', this.close, { once: true, signal: this.abort.signal });
    try {
      this.messages ??= await this.start();
      for (;;) {
        const { done, value } = await this.messages.next();
        if (done) throw new Error('it stopped before it had answered');
        for (const part of messageParts(value, this.state)) {
          yield part;
          if (part.type !== 'finish') continue;
          if (part.finishReason === 'stop') this.close();
          return;
        }
      }
    } catch (error) {
      this.close();
      throw this.failure ?? error;
    }
  }

  readonly close = (): void => {
    if (this.abort.signal.aborted) return;
    // Without this, Claude takes the end for a failed tool call and thinks on for a moment.
    void this.query?.interrupt?.().catch(() => undefined);
    this.abort.abort();
    void this.messages?.return?.()?.catch(() => undefined);
  };

  /** The answer to a call. Claude can ask for it before it is there, and it can be there before Claude asks. */
  private answerTo(toolCallId: string) {
    let answer = this.answers.get(toolCallId);
    if (!answer) {
      let resolve!: (answer: CallToolResult) => void;
      answer = { promise: new Promise((done) => (resolve = done)), resolve };
      this.answers.set(toolCallId, answer);
    }
    return answer;
  }

  private async start(): Promise<AsyncIterator<RawMessage>> {
    const { system, content } = promptParts(this.params.prompt);
    const tools = (this.params.tools ?? []).filter((item): item is LanguageModelV2FunctionTool => item.type === 'function');
    const executable = this.options.queryImpl ? undefined : findClaudeCodeExecutable();
    const run = this.options.queryImpl ?? (await import('@anthropic-ai/claude-agent-sdk')).query;
    const started = run({
      prompt: (async function* (): AsyncGenerator<SDKUserMessage> {
        yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null };
      })(),
      options: {
        model: this.options.modelId,
        ...(this.options.cwd ? { cwd: this.options.cwd } : {}),
        ...(system ? { systemPrompt: system } : {}),
        ...thinkingOptions(this.options.reasoningEffort),
        includePartialMessages: true,
        // The agent's instructions come from Ujima. Without these two, the owner's
        // personal Claude settings (hooks, CLAUDE.md, permissions) would apply to
        // every agent, and each turn would land in their Claude session history.
        settingSources: [],
        persistSession: false,
        abortController: this.abort,
        env: claudeEnvironment(),
        pathToClaudeCodeExecutable: executable,
        tools: [],
        allowedTools: tools.map(({ name }) => `${MCP_TOOL_PREFIX}${name}`),
        strictMcpConfig: true,
        ...(tools.length ? { mcpServers: { [MCP_SERVER_NAME]: this.toolServer(tools) } } : {}),
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
      },
    });
    this.query = started;
    return (started as AsyncIterable<RawMessage>)[Symbol.asyncIterator]();
  }

  /** Offers the tools of the agent to Claude. A call waits here until the next step brings its answer. */
  private toolServer(tools: LanguageModelV2FunctionTool[]) {
    const server = new Server({ name: MCP_SERVER_NAME, version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: tools.map(({ name, description, inputSchema }) => ({
        name,
        description: description ?? name,
        inputSchema: { ...inputSchema, type: 'object' as const } as { type: 'object' },
        // Without the size, Claude Code puts a long answer in a file, and Claude has no tool here to read it.
        _meta: { 'anthropic/alwaysLoad': true, 'anthropic/maxResultSizeChars': 500_000 },
      })),
    }));
    server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
      const toolCallId = params._meta?.['claudecode/toolUseId'];
      if (typeof toolCallId === 'string') return this.answerTo(toolCallId).promise;
      this.failure = new LLMError('bad_config', 'This Claude Code is too old for Ujima. Run "claude update", then retry.');
      this.close();
      throw this.failure;
    });
    return { type: 'sdk' as const, name: MCP_SERVER_NAME, instance: server as never };
  }
}

function runError(error: unknown, signal: AbortSignal | undefined): Error {
  if (signal?.aborted) return new DOMException('Aborted', 'AbortError');
  if (error instanceof LLMError) return error;
  return new Error(`Claude Code error: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
}

/** Call `close` when an agent has finished: a run that was stopped after a tool call still waits for the answer. */
export function createClaudeCodeModel(options: ClaudeCodeModelOptions): LanguageModel & { close(): void } {
  let run: ClaudeCodeRun | undefined;

  const doStream = async (params: LanguageModelV2CallOptions) => {
    if (!run?.resume(params.prompt)) {
      run?.close();
      run = new ClaudeCodeRun(options, params);
    }
    const current = run;
    const parts = current.step(params.abortSignal);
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
      cancel: current.close,
    });
    return { stream, request: { body: { model: options.modelId } } };
  };

  const model = {
    specificationVersion: 'v2' as const,
    provider: 'anthropic.claude-code',
    modelId: options.modelId,
    supportedUrls: {},
    doStream,
    close: () => run?.close(),

    async doGenerate(params: LanguageModelV2CallOptions) {
      const { stream, request } = await doStream(params);
      const content: LanguageModelV2Content[] = [];
      let finish: Pick<Extract<LanguageModelV2StreamPart, { type: 'finish' }>, 'finishReason' | 'usage'> | undefined;
      for await (const part of stream) {
        if (part.type === 'error') throw part.error;
        if (part.type === 'text-delta') content.push({ type: 'text', text: part.delta });
        else if (part.type === 'reasoning-delta') content.push({ type: 'reasoning', text: part.delta });
        else if (part.type === 'tool-call') content.push(part);
        else if (part.type === 'finish') finish = part;
      }
      return {
        content,
        finishReason: finish?.finishReason ?? 'unknown',
        usage: finish?.usage ?? usageFrom(undefined),
        warnings: [],
        request,
        response: { modelId: options.modelId, timestamp: new Date() },
      };
    },
  };

  return model as unknown as LanguageModel & { close(): void };
}

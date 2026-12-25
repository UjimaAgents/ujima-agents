import { z } from 'zod';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:os';
import type { ChildProcess } from 'node:child_process';
import { childProcessEnv, parseShellToolCallArgs, shellInvocationDisplayLine } from '@ujima/shared';
import { CappedText } from '../utils/capped-text.js';
import type { OrchestratorTool } from './types.js';
import type { ToolInvocationInput } from '../services/tool-service.js';

const DEFAULT_TIMEOUT_SECONDS = 30;
const MAX_TIMEOUT_SECONDS = 600;

export const ShellSchema = z.object({
  operation: z.enum(['execute', 'send_input', 'read_output', 'wait', 'terminate']).optional()
    .describe('Default execute. The others need the job_id of a background job.'),
  command: z.string().optional(),
  args: z.array(z.string()).optional().describe('Arguments, when command is only the program name.'),
  cwd: z.string().optional(),
  background: z.boolean().optional().describe('For servers and other long commands. Returns a job_id.'),
  timeout: z.number().int().min(1).max(MAX_TIMEOUT_SECONDS).optional()
    .describe(`Seconds before the command is stopped, or before wait returns. Default ${DEFAULT_TIMEOUT_SECONDS}.`),
  job_id: z.string().optional(),
  input: z.string().optional().describe('Text for send_input.'),
});

interface ShellJob {
  id: string;
  /** Only the agent that started a job may use it. The run is for the API, which lists jobs by run. */
  owner: Pick<ToolInvocationInput, 'organizationId' | 'memberId' | 'runId'>;
  process: ChildProcess;
  cwd: string;
  /** Single-line display for terminal chrome (same as chat trace). */
  commandDisplay: string;
  stdout: CappedText;
  stderr: CappedText;
  status: 'running' | 'exited' | 'error';
  exitCode?: number;
  error?: string;
  /** Settles when the process and everything that holds its output have ended. */
  done: Promise<void>;
}

export interface BackgroundJobSnapshot {
  id: string;
  status: 'running' | 'exited' | 'error';
  cwd: string;
  commandLine: string;
  stdout: string;
  stderr: string;
  exitCode?: number;
  error?: string;
}

const backgroundJobs = new Map<string, ShellJob>();
const MAX_FINISHED_JOBS = 100;

/** After SIGTERM, send SIGKILL if the child has not exited (handles ignored SIGTERM). */
const TERMINATION_GRACE_MS = 10_000;
const TIMEOUT_GRACE_MS = 2_000;

/** Commands that a run is waiting for. */
const foreground = new Set<ShellJob>();
// Each command has its own process group, so it would outlive us.
process.once('exit', () => {
  for (const job of [...foreground, ...backgroundJobs.values()]) {
    if (job.status === 'running') signalJob(job, 'SIGKILL');
  }
});

/** Stops the command a run waits for. Its background jobs go on: a person can stop each of them. */
export function stopForegroundCommands(runId: string): void {
  for (const job of foreground) if (job.owner.runId === runId) stopJob(job, TIMEOUT_GRACE_MS);
}

function startJob(
  owner: ShellJob['owner'],
  command: string,
  args: string[],
  options: { cwd: string; commandDisplay: string; stdin: 'pipe' | 'ignore' },
): ShellJob {
  // Windows: run via cmd.exe so builtins (`dir`, etc.) and typical user commands work.
  // Unix: when `args` is empty, run the command string through the shell so quotes and
  // operators work (`printf "ok"`). When `args` is non-empty, use an explicit argv and
  // no shell so path/workspace hardening tests can target real binaries (`sh`, `cat`).
  const win32 = process.platform === 'win32';
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: childProcessEnv(),
    shell: win32 || args.length === 0,
    windowsHide: true,
    // A process group of its own, so that stopping it also stops what it started.
    detached: !win32,
    stdio: [options.stdin, 'pipe', 'pipe'],
  });
  const hint = 'To see them, run a command that prints less, for example with grep, head or tail.';
  const job: ShellJob = {
    id: randomUUID(),
    owner,
    process: child,
    cwd: options.cwd,
    commandDisplay: options.commandDisplay,
    stdout: new CappedText(hint),
    stderr: new CappedText(hint),
    status: 'running',
    done: new Promise((resolve) => {
      child.on('error', (error) => {
        job.status = 'error';
        job.error = error.message;
        resolve();
      });
      child.on('close', (code, signal) => {
        if (job.status === 'running') job.status = 'exited';
        // A command that a signal stopped has no exit code. Shells report 128 + the signal.
        job.exitCode = code ?? 128 + (signal ? constants.signals[signal] : 0);
        resolve();
      });
    }),
  };
  // The program may stop reading before we stop writing.
  child.stdin?.on('error', () => undefined);
  child.stdout?.setEncoding('utf8').on('data', (text: string) => job.stdout.add(text));
  child.stderr?.setEncoding('utf8').on('data', (text: string) => job.stderr.add(text));
  return job;
}

function signalJob(job: ShellJob, signal: 'SIGTERM' | 'SIGKILL'): boolean {
  try {
    if (process.platform === 'win32' || job.process.pid === undefined) return job.process.kill(signal);
    return process.kill(-job.process.pid, signal);
  } catch {
    return false; // Already gone.
  }
}

function stopJob(job: ShellJob, graceMs: number): boolean {
  if (job.status !== 'running' || !signalJob(job, 'SIGTERM')) return false;
  const timer = setTimeout(() => signalJob(job, 'SIGKILL'), graceMs);
  void job.done.then(() => clearTimeout(timer));
  return true;
}

/** Waits for the job to end, but no longer than `ms`. */
async function waitForJob(job: ShellJob, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    job.done,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}

function keepBackgroundJob(job: ShellJob): void {
  backgroundJobs.set(job.id, job);
  const finished = [...backgroundJobs.values()].filter((item) => item.status !== 'running');
  for (const old of finished.slice(0, -MAX_FINISHED_JOBS)) backgroundJobs.delete(old.id);
}

function snapshot(job: ShellJob): BackgroundJobSnapshot {
  return {
    id: job.id,
    status: job.status,
    cwd: job.cwd,
    commandLine: job.commandDisplay,
    stdout: job.stdout.toString(),
    stderr: job.stderr.toString(),
    exitCode: job.exitCode,
    error: job.error,
  };
}

function runJob(runId: string, jobId: string): ShellJob | undefined {
  const job = backgroundJobs.get(jobId);
  return job?.owner.runId === runId ? job : undefined;
}

export function listBackgroundJobs(runId: string) {
  return [...backgroundJobs.values()]
    .filter((job) => job.owner.runId === runId)
    .map((job) => ({ id: job.id, status: job.status, cwd: job.cwd, commandLine: job.commandDisplay }));
}

/** Non-destructive read of buffered stdout/stderr for live UI polling (does not clear buffers). */
export function peekBackgroundJob(runId: string, jobId: string): BackgroundJobSnapshot | null {
  const job = runJob(runId, jobId);
  return job ? snapshot(job) : null;
}

export function terminateBackgroundJob(runId: string, jobId: string): boolean {
  const job = runJob(runId, jobId);
  return !!job && stopJob(job, TERMINATION_GRACE_MS);
}

export const shellTool: OrchestratorTool<typeof ShellSchema> = {
  id: 'shell',
  schema: ShellSchema,
  toInvocation: (args) => {
    const operation = args.operation ?? 'execute';
    if (operation === 'execute') {
      return {
        action: 'execute',
        resourceType: 'shell',
        resourcePath: args.cwd,
        input: {
          operation,
          command: args.command,
          ...(args.args ? { args: args.args } : {}),
          cwd: args.cwd,
          background: args.background,
          ...(args.timeout ? { timeout: args.timeout } : {}),
        },
      };
    }
    return {
      action: 'execute',
      resourceType: 'shell',
      resourcePath: undefined,
      input: args,
    };
  },
  execute: async ({ invocation, team, reportJobsChanged }) => {
    const input = invocation.input ?? {};
    const seconds = typeof input.timeout === 'number' ? input.timeout : DEFAULT_TIMEOUT_SECONDS;
    const timeoutMs = Math.min(seconds, MAX_TIMEOUT_SECONDS) * 1000;

    if (input.operation && input.operation !== 'execute') {
      const job = backgroundJobs.get(String(input.job_id));
      if (
        !job ||
        job.owner.organizationId !== invocation.organizationId ||
        job.owner.memberId !== invocation.memberId
      ) {
        throw new Error(`Job ${String(input.job_id)} not found. Jobs end when the app restarts.`);
      }
      if (input.operation === 'send_input') {
        if (job.status !== 'running') throw new Error(`Job ${job.id} has ended`);
        job.process.stdin?.write(String(input.input ?? ''));
        return { status: 'input_sent' };
      }
      if (input.operation === 'terminate') {
        if (!stopJob(job, TERMINATION_GRACE_MS)) throw new Error(`Job ${job.id} has already ended`);
        return { status: 'terminated' };
      }
      if (input.operation === 'wait') await waitForJob(job, timeoutMs);
      return snapshot(job);
    }

    const { command } = input;
    if (typeof command !== 'string') {
      throw new Error("Input 'command' must be a string");
    }
    const args = Array.isArray(input.args) ? input.args.map((arg) => String(arg)) : [];
    const background = !!input.background;
    const display = parseShellToolCallArgs(input);
    const job = startJob(
      { organizationId: invocation.organizationId, memberId: invocation.memberId, runId: invocation.runId },
      command,
      args,
      {
        cwd: typeof input.cwd === 'string' ? input.cwd : team.workspace.root,
        commandDisplay: display ? shellInvocationDisplayLine(display) : [command, ...args].join(' '),
        stdin: background ? 'pipe' : 'ignore',
      },
    );

    if (background) {
      keepBackgroundJob(job);
      reportJobsChanged?.();
      void job.done.then(() => reportJobsChanged?.());
      return {
        job_id: job.id,
        message: `Background job started. Use wait or read_output with job_id ${job.id} to view logs.`,
      };
    }

    foreground.add(job);
    await waitForJob(job, timeoutMs);
    const timedOut = job.status === 'running';
    if (timedOut) {
      stopJob(job, TIMEOUT_GRACE_MS);
      await waitForJob(job, TIMEOUT_GRACE_MS + 1_000);
    }
    foreground.delete(job);
    if (job.error) throw new Error(job.error);
    return {
      stdout: job.stdout.toString(),
      stderr: job.stderr.toString(),
      exitCode: job.exitCode ?? null,
      ...(timedOut
        ? {
            timedOut,
            message: `Stopped after ${timeoutMs / 1000} seconds. Pass a longer timeout, or background: true for a command that keeps running.`,
          }
        : {}),
    };
  },
};

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  listBackgroundJobs,
  peekBackgroundJob,
  terminateBackgroundJob,
  shellTool,
} from './shell.js';

const unixDescribe = process.platform === 'win32' ? describe.skip : describe;

unixDescribe('shellTool background termination', () => {
  it('keeps the job registered after terminate until the process exits', async () => {
    const runId = `run-bg-${Math.random().toString(36).slice(2)}`;
    const execResult = (await shellTool.execute({
      invocation: {
        organizationId: 'org-1',
        runId,
        memberId: 'agent-1',
        toolCallId: 'tool-1',
        toolId: 'shell',
        action: 'execute',
        resourceType: 'shell',
        resourcePath: '/',
        input: {
          command: 'sleep',
          args: ['30'],
          cwd: process.cwd(),
          background: true,
        },
      },
      team: { workspace: { root: process.cwd() } } as never,
      repo: {} as never,
      conversations: {} as never,
    })) as { job_id: string };

    const { job_id: jobId } = execResult;
    expect(peekBackgroundJob(runId, jobId)?.status).toBe('running');

    expect(terminateBackgroundJob(runId, jobId)).toBe(true);
    expect(peekBackgroundJob(runId, jobId)).not.toBeNull();
  });

  it('waits for the job to exit instead of returning on first output', async () => {
    const runId = `run-wait-${Math.random().toString(36).slice(2)}`;
    const execResult = (await shellTool.execute({
      invocation: {
        organizationId: 'org-1',
        runId,
        memberId: 'agent-1',
        toolCallId: 'tool-1',
        toolId: 'shell',
        action: 'execute',
        resourceType: 'shell',
        resourcePath: '/',
        input: {
          command: 'sh',
          args: ['-c', 'printf ready; sleep 1'],
          cwd: process.cwd(),
          background: true,
        },
      },
      team: { workspace: { root: process.cwd() } } as never,
      repo: {} as never,
      conversations: {} as never,
    })) as { job_id: string };

    const waitPromise = shellTool.execute({
      invocation: {
        organizationId: 'org-1',
        runId,
        memberId: 'agent-1',
        toolCallId: 'tool-2',
        toolId: 'shell',
        action: 'execute',
        resourceType: 'shell',
        input: {
          operation: 'wait',
          job_id: execResult.job_id,
        },
      },
      team: { workspace: { root: process.cwd() } } as never,
      repo: {} as never,
      conversations: {} as never,
    }) as Promise<{ status: string; stdout: string }>;

    const race = await Promise.race<string>([
      waitPromise.then(() => 'resolved'),
      new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 150)),
    ]);

    expect(race).toBe('pending');

    const snapshot = await waitPromise;
    expect(snapshot.status).toBe('exited');
    expect(snapshot.stdout).toBe('ready');
  });

  it('lists command metadata and keeps output after read_output', async () => {
    const runId = `run-list-${Math.random().toString(36).slice(2)}`;
    const execResult = (await shellTool.execute({
      invocation: {
        organizationId: 'org-1',
        runId,
        memberId: 'agent-1',
        toolCallId: 'tool-1',
        toolId: 'shell',
        action: 'execute',
        resourceType: 'shell',
        resourcePath: process.cwd(),
        input: {
          command: 'sh',
          args: ['-c', 'printf visible; sleep 1'],
          cwd: process.cwd(),
          background: true,
        },
      },
      team: { workspace: { root: process.cwd() } } as never,
      repo: {} as never,
      conversations: {} as never,
    })) as { job_id: string };

    const listed = listBackgroundJobs(runId).find((job) => job.id === execResult.job_id);
    expect(listed).toMatchObject({ cwd: process.cwd(), commandLine: 'sh -c printf visible; sleep 1' });

    await new Promise((resolve) => setTimeout(resolve, 100));
    await shellTool.execute({
      invocation: {
        organizationId: 'org-1',
        runId,
        memberId: 'agent-1',
        toolCallId: 'tool-2',
        toolId: 'shell',
        action: 'execute',
        resourceType: 'shell',
        input: { operation: 'read_output', job_id: execResult.job_id },
      },
      team: { workspace: { root: process.cwd() } } as never,
      repo: {} as never,
      conversations: {} as never,
    });

    expect(peekBackgroundJob(runId, execResult.job_id)?.stdout).toContain('visible');
    terminateBackgroundJob(runId, execResult.job_id);
  });
});

function runShell(input: Record<string, unknown>, caller: Record<string, string> = {}) {
  return shellTool.execute({
    invocation: {
      organizationId: 'org-1',
      runId: 'run-1',
      memberId: 'agent-1',
      ...caller,
      toolCallId: 'tool-1',
      toolId: 'shell',
      action: 'execute',
      resourceType: 'shell',
      input: { cwd: process.cwd(), ...input },
    },
    team: { workspace: { root: process.cwd() } } as never,
    repo: {} as never,
    conversations: {} as never,
  }) as Promise<Record<string, unknown>>;
}

unixDescribe('shellTool commands', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([{ command: 'env' }, { command: 'env', args: ['-u', 'NOTHING'] }])(
    'does not hand our secrets to a command: %j',
    async (input) => {
      vi.stubEnv('OPENAI_API_KEY', 'hunter2');
      vi.stubEnv('UJIMA_TOKEN', 'hunter2');
      vi.stubEnv('GIT_AUTHOR_NAME', 'Ann');
      const { stdout } = await runShell(input);
      expect(stdout).not.toContain('hunter2');
      expect(stdout).toContain('GIT_AUTHOR_NAME=Ann');
      expect(stdout).toMatch(/^PATH=/m);
    },
  );

  it('returns the output and the exit code of a command that fails', async () => {
    expect(await runShell({ command: 'echo out; echo err >&2; exit 3' })).toEqual({
      stdout: 'out\n',
      stderr: 'err\n',
      exitCode: 3,
    });
    expect(await runShell({ command: 'kill -9 $$' })).toMatchObject({ exitCode: 137 });
    await expect(runShell({ command: 'no-such-program', args: ['x'] })).rejects.toThrow('ENOENT');
  });

  it('keeps the output of a command that runs too long, and stops everything it started', async () => {
    const result = await runShell({ command: '(trap "" TERM; sleep 30) & echo $!; wait', timeout: 1 });
    expect(result).toMatchObject({ timedOut: true, message: expect.stringContaining('after 1 seconds') });
    const childPid = Number(result.stdout);
    expect(childPid).toBeGreaterThan(0);
    // A killed process stays listed until the system has cleared it.
    await vi.waitFor(() => expect(() => process.kill(childPid, 0)).toThrow('ESRCH'));
  }, 10_000);

  it('does not wait for input that nobody can give', async () => {
    expect(await runShell({ command: 'cat' })).toMatchObject({ stdout: '', exitCode: 0 });
  });

  it('keeps the start and the end of long output', async () => {
    const { stdout } = (await runShell({ command: 'echo first; seq 1 100000; echo last' })) as { stdout: string };
    expect(stdout.length).toBeLessThan(31_000);
    expect(stdout).toMatch(/^first\n1\n2\n/);
    expect(stdout).toMatch(/\n100000\nlast\n$/);
    expect(stdout).toMatch(/\[\d+ characters cut here\. To see them, /);
  });

  it('lets the same agent use a job in a later run, and nobody else', async () => {
    const { job_id } = await runShell({ command: 'read line; echo "got $line"', background: true });
    const later = { runId: 'run-2' };
    expect(await runShell({ operation: 'wait', job_id, timeout: 1 }, later)).toMatchObject({ status: 'running' });
    for (const other of [{ memberId: 'agent-2' }, { organizationId: 'org-2' }]) {
      for (const operation of ['read_output', 'send_input', 'terminate', 'wait']) {
        await expect(runShell({ operation, job_id, input: 'x\n' }, other)).rejects.toThrow('not found');
      }
    }
    expect(peekBackgroundJob('run-2', String(job_id))).toBeNull();

    await runShell({ operation: 'send_input', job_id, input: 'hi\n' }, later);
    expect(await runShell({ operation: 'wait', job_id }, later)).toMatchObject({
      status: 'exited',
      stdout: 'got hi\n',
      exitCode: 0,
    });
  });
});

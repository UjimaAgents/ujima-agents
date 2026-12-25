import chalk from 'chalk';
import { readFileSync, mkdirSync, writeFileSync, existsSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { emitKeypressEvents } from 'node:readline';
import { superviseChildren } from './start-supervisor.js';
import { maybeLoadTeam } from '@ujima/runtime-core';
import { DEFAULT_BIND_HOST, DEFAULT_BIND_PORT } from '@ujima/api-schema';
import {
  findMonorepoRoot,
  resolvePackagedRuntimeDir,
  buildPackagedWebNodePath,
  resolveWebServerCwd,
  resolveWebServerEntry,
} from './runtime-paths.js';
import { compareVersions, getLocalVersion } from './version.js';
import {
  printCommandRow,
  printInfoRow,
  printReadyLine,
  printSplash,
} from './cli-branding.js';
import {
  DEFAULT_WEB_PORT,
  announceWhenReady,
  buildWebUrl,
  openBrowser,
  shouldSkipOpenBrowser,
  waitForHttpReady,
} from './open-browser.js';
import {
  MIN_PASSWORD_LENGTH,
  askNewPassword,
  assertRequiredInitFlags,
  completeInitArgsInteractively,
  isValidEmail,
  parseInitArgs,
  stripTrailingNewline,
  type CompleteInitArgs,
  type InitArgs,
  type PromptIO,
} from './init-flow.js';
import {
  describeOnboardingFailure,
  describeResetPasswordFailure,
  formatFailureLines,
  formatOnboardingSuccess,
  webBaseUrl,
} from './onboarding-output.js';
import {
  fetchOnboardingStatus,
  isApiHealthy,
  isPortInUse,
  landingUrl,
  readPipedStdin,
  type OnboardingStatus,
} from './stack-probe.js';
import {
  isYes,
  pidsToStop,
  readPreferences,
  shouldAskStartupPrompt,
  writePreferences,
  type PidFileData,
} from './runtime-state.js';
import {
  logDir as autoStartupLogDir,
  pidFilePath as autoStartupPidFile,
  registerStartup,
  unregisterStartup,
  isStartupRegistered,
} from './auto-startup.js';

export { compareVersions, getLocalVersion } from './version.js';

function resolveHomeDir(): string {
  const fromEnv = process.env.UJIMA_HOME;
  if (fromEnv && fromEnv.trim() !== '') return fromEnv;
  return join(homedir(), '.ujima');
}

function loadToken(homeDir: string): string {
  const fromEnv = process.env.UJIMA_TOKEN;
  if (fromEnv && fromEnv.trim() !== '') return fromEnv;
  try {
    return readFileSync(join(homeDir, 'token'), 'utf8').trim();
  } catch {
    throw new Error(
      `ujima: no token found.\n` +
      `  The API daemon must be running to generate a token.\n` +
      `  Fix: Run 'ujima start' in a separate terminal, then run 'ujima init' here.\n` +
      `  Token location: ${join(homeDir, 'token')}`,
    );
  }
}

function baseUrl(): string {
  const host = process.env.UJIMA_BIND_HOST ?? DEFAULT_BIND_HOST;
  const port = process.env.UJIMA_PORT ?? String(DEFAULT_BIND_PORT);
  return `http://${host}:${port}`;
}

function promptHiddenInput(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error('ujima: hidden password input requires an interactive terminal');
  }

  return new Promise((resolve) => {
    process.stdout.write(prompt);
    emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();

    let password = '';
    let done = false;
    const cleanup = () => {
      process.stdin.off('keypress', onKeypress);
      process.stdin.setRawMode(false);
      process.stdin.pause();
    };
    const finish = () => {
      if (done) return;
      done = true;
      cleanup();
      process.stdout.write('\n');
      resolve(password);
    };
    const abort = () => {
      if (done) return;
      done = true;
      cleanup();
      process.stdout.write('\n');
      process.exit(130);
    };
    const onKeypress = (str: string, key?: { name?: string; ctrl?: boolean; meta?: boolean }) => {
      if (key?.ctrl && key.name === 'c') {
        abort();
        return;
      }
      if (key?.name === 'return' || key?.name === 'enter') {
        finish();
        return;
      }
      if (key?.name === 'backspace' || key?.name === 'delete') {
        if (password.length > 0) {
          password = password.slice(0, -1);
          process.stdout.write('\b \b');
        }
        return;
      }
      if (!key?.ctrl && !key?.meta && str.length > 0) {
        password += str;
        process.stdout.write('*');
      }
    };

    process.stdin.on('keypress', onKeypress);
  });
}

/** Both ends are a terminal, so we can ask questions. */
function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

async function askLine(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on('SIGINT', () => {
    rl.close();
    process.stdout.write('\n');
    process.exit(130);
  });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

function terminalPromptIO(): PromptIO {
  return {
    ask: askLine,
    askHidden: promptHiddenInput,
    print: (line) => console.info(line),
  };
}

/** Password from piped stdin (`echo "pass" | ujima ... -p -`). */
async function readPasswordFromPipe(command: string): Promise<string> {
  const password = stripTrailingNewline(await readPipedStdin());
  if (!password) throw new Error(`ujima ${command}: no password received on stdin`);
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`ujima ${command}: password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  return password;
}

function writeLines(stream: NodeJS.WriteStream, lines: string[]): void {
  stream.write(`${lines.join('\n')}\n`);
}

function printCannotConnect(title: string, err: unknown): void {
  writeLines(process.stderr, [
    `${chalk.red('✗')} ${chalk.bold(`${title}:`)} cannot connect to the Ujima API at ${baseUrl()}.`,
    `  Start Ujima first: ${chalk.cyan('ujima start')} (in another terminal), then run this again.`,
    chalk.dim(`  Details: ${err instanceof Error ? err.message : String(err)}`),
  ]);
}

function isDevMode(): boolean {
  return process.env.UJIMA_DEV === '1' || findMonorepoRoot(__dirname) !== null;
}

async function resolveInitOptions(args: InitArgs): Promise<CompleteInitArgs> {
  if (isInteractive()) {
    return completeInitArgsInteractively(args, terminalPromptIO(), { cwd: process.cwd() });
  }
  assertRequiredInitFlags(args);
  let ownerPassword = args.ownerPassword;
  if (!ownerPassword) {
    ownerPassword = process.stdin.isTTY
      ? await promptHiddenInput(`Owner password (min ${MIN_PASSWORD_LENGTH} chars): `)
      : await readPasswordFromPipe('init');
  }
  return { ...(args as CompleteInitArgs), ownerPassword };
}

async function cmdInit(argv: string[]): Promise<void> {
  const args = parseInitArgs(argv);
  const homeDir = resolveHomeDir();
  const token = loadToken(homeDir);
  // Before the prompts, so a mistyped --config path doesn't cost the user their answers.
  const team = await maybeLoadTeam(args.configPath);

  if (Object.keys(args.providerKeys).length > 0) {
    process.stderr.write(
      chalk.dim('Tip: omit --provider to enter the key without saving it in shell history.') + '\n',
    );
  }

  // Don't make someone fill in every field only to learn the API is down.
  if (isInteractive() && !(await isApiHealthy(baseUrl()))) {
    printCannotConnect('Setup failed', new Error('health check did not respond'));
    process.exit(1);
  }

  const opts = await resolveInitOptions(args);

  const teamPayload = team
    ? {
        name: team.config.name,
        agents: team.config.agents,
        roles: team.config.roles,
        channels: team.config.channels,
        providers: team.config.providers,
        organizationChart: team.config.organizationChart,
        policies: team.config.policies,
      }
    : {};

  const body = {
    organizationName: opts.organizationName,
    ownerName: opts.ownerName,
    ownerEmail: opts.ownerEmail,
    ownerPassword: opts.ownerPassword,
    workspaceRoot: opts.workspaceRoot,
    providerKeys: opts.providerKeys,
    team: teamPayload,
  };

  let res: Response;
  try {
    res = await fetch(`${baseUrl()}/api/onboarding`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    printCannotConnect('Setup failed', err);
    process.exit(1);
  }

  const text = await res.text();
  if (!res.ok) {
    const failure = describeOnboardingFailure({
      status: res.status,
      bodyText: text,
      ownerEmail: opts.ownerEmail,
    });
    writeLines(process.stderr, formatFailureLines(failure, 'Setup failed'));
    process.exit(1);
  }
  writeLines(
    process.stdout,
    formatOnboardingSuccess(text, {
      organizationName: opts.organizationName,
      ownerEmail: opts.ownerEmail,
      workspaceRoot: opts.workspaceRoot,
    }),
  );
}

function parseResetPasswordArgs(argv: string[]): { email: string } {
  let email: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--email' || arg === '-e') {
      email = argv[++i];
      if (email === undefined) throw new Error(`ujima reset-password: missing value for ${arg}`);
    } else {
      throw new Error(`ujima reset-password: unknown argument "${arg}"`);
    }
  }
  if (!email) throw new Error('ujima reset-password: --email is required');
  if (!isValidEmail(email)) throw new Error(`ujima reset-password: not a valid email address: ${email}`);
  return { email: email.trim() };
}

async function cmdResetPassword(argv: string[]): Promise<void> {
  const { email } = parseResetPasswordArgs(argv);
  const token = loadToken(resolveHomeDir());

  const newPassword = process.stdin.isTTY
    ? await askNewPassword(terminalPromptIO(), 'New password')
    : await readPasswordFromPipe('reset-password');

  let res: Response;
  try {
    res = await fetch(`${baseUrl()}/api/auth/reset-owner-password`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ email, newPassword }),
    });
  } catch (err) {
    printCannotConnect('Password reset failed', err);
    process.exit(1);
  }

  const text = await res.text();
  if (!res.ok) {
    writeLines(
      process.stderr,
      formatFailureLines(describeResetPasswordFailure(res.status, text), 'Password reset failed'),
    );
    process.exit(1);
  }
  process.stdout.write(
    `${chalk.green('✓')} ${chalk.bold(`Password updated for ${email}.`)} Sign in at ${chalk.cyan.underline(`${webBaseUrl()}/login`)}\n`,
  );
}

interface StartOptions {
  passthrough: string[];
  noOpen: boolean;
  background: boolean;
  registerStartup: boolean;
  unregisterStartup: boolean;
}

function parseStartArgv(argv: string[]): StartOptions {
  const noOpen = argv.includes('--no-open');
  const background = argv.includes('--background') || argv.includes('-b');
  const registerStartup = argv.includes('--register-startup');
  const unregisterStartup = argv.includes('--unregister-startup');
  const passthrough = argv.filter(
    (arg) =>
      arg !== '--no-open' &&
      arg !== '--background' &&
      arg !== '-b' &&
      arg !== '--register-startup' &&
      arg !== '--unregister-startup',
  );
  return { passthrough, noOpen, background, registerStartup, unregisterStartup };
}

/** Best-effort onboarding status using the daemon token; any failure → "unknown". */
async function currentOnboardingStatus(): Promise<OnboardingStatus> {
  let token: string;
  try {
    token = loadToken(resolveHomeDir());
  } catch {
    return 'unknown';
  }
  return fetchOnboardingStatus(baseUrl(), token);
}

/**
 * Before spawning: if Ujima is already up, point the user at it and exit 0.
 * If our ports are taken by something else, explain how to fix it and exit 1.
 */
async function preflightStart(argv: string[]): Promise<void> {
  if (await isApiHealthy(baseUrl())) {
    const webUrl = buildWebUrl();
    console.info(`${chalk.green('✓')} ${chalk.bold('Ujima is already running at')} ${chalk.cyan.underline(webUrl)}`);
    console.info(chalk.gray('  Stop it with: ') + chalk.cyan('ujima stop'));
    const status = await currentOnboardingStatus();
    const target = landingUrl(webUrl, status);
    if (status === 'pending') {
      console.info(`Finish setup in your browser: ${chalk.cyan.underline(target)}`);
    }
    if (!shouldSkipOpenBrowser(argv)) openBrowser(target);
    process.exit(0);
  }

  const apiHost = process.env.UJIMA_BIND_HOST ?? DEFAULT_BIND_HOST;
  const apiPort = Number(process.env.UJIMA_PORT ?? DEFAULT_BIND_PORT);
  const webHost = process.env.WEB_HOST ?? '127.0.0.1';
  const webPort = Number(process.env.WEB_PORT ?? DEFAULT_WEB_PORT);
  const checks: { port: number; host: string; envVar: string; example: string }[] = [
    { port: apiPort, host: apiHost, envVar: 'UJIMA_PORT', example: '8080' },
    { port: webPort, host: webHost, envVar: 'WEB_PORT', example: '3500' },
  ];
  for (const check of checks) {
    if (!Number.isInteger(check.port) || check.port <= 0) continue;
    if (await isPortInUse(check.port, check.host)) {
      writeLines(process.stderr, [
        `${chalk.red('✗')} ${chalk.bold(`Port ${check.port} is already in use by another program.`)}`,
        `  Use another port: ${chalk.cyan(`${check.envVar}=${check.example} ujima start`)}`,
        `  Find what is using it: ${chalk.cyan(`lsof -i :${check.port}`)}`,
      ]);
      process.exit(1);
    }
  }
}

/** Ask once (interactive packaged start only) whether to start on boot. Never registers silently. */
async function maybeAskStartupPreference(explicitStartupFlag: boolean): Promise<void> {
  const homeDir = resolveHomeDir();
  if (explicitStartupFlag) {
    writePreferences(homeDir, { startupPromptAnswered: true });
    return;
  }
  const interactive = isInteractive();
  if (!interactive) return;
  const preferences = readPreferences(homeDir);
  if (preferences.startupPromptAnswered === true) return;
  if (
    !shouldAskStartupPrompt({
      interactive,
      preferences,
      alreadyRegistered: isStartupRegistered(),
      explicitStartupFlag,
    })
  ) {
    return;
  }
  const answer = await askLine('Start Ujima automatically when your computer boots? [y/N] ');
  writePreferences(homeDir, { startupPromptAnswered: true });
  if (isYes(answer)) {
    const result = registerStartup();
    if (result.success) {
      console.info(`${chalk.green('✓')} ${chalk.bold('Ujima will start automatically when your computer boots')}`);
    } else {
      process.stderr.write(
        `${chalk.yellow('⚠')} ${chalk.bold('Could not register auto-startup')}${chalk.gray(`: ${result.error ?? 'unknown error'}`)}\n`,
      );
    }
  }
  console.info(chalk.dim('Change this later: ujima startup register | ujima startup unregister'));
}

const BACKGROUND_READY_TIMEOUT_MS = 60_000;

async function startBackground(runtimeDir: string, opts: StartOptions): Promise<void> {
  const apiEntry = join(runtimeDir, 'api', 'main.js');
  const webRuntimeDir = join(runtimeDir, 'web');
  const webEntry = resolveWebServerEntry(webRuntimeDir);
  if (!webEntry) {
    process.stderr.write(
      `ujima start: web server entry not found under ${webRuntimeDir}\n`,
    );
    process.exit(1);
  }

  const homeDir = resolveHomeDir();
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(autoStartupLogDir(), { recursive: true });

  const webPort = process.env.WEB_PORT ?? DEFAULT_WEB_PORT;
  const webCwd = resolveWebServerCwd(webRuntimeDir, webEntry);

  const apiLog = join(autoStartupLogDir(), 'api.log');
  const webLog = join(autoStartupLogDir(), 'web.log');
  // Passing a newly-created WriteStream races its `open` event. launchd can
  // spawn us before `fd` exists, making Node reject the whole daemon start.
  const apiLogFd = openSync(apiLog, 'a');
  const webLogFd = openSync(webLog, 'a');
  let apiChild;
  let webChild;
  try {
    apiChild = spawn(process.execPath, [apiEntry, ...opts.passthrough], {
      env: { ...process.env, UJIMA_HOME: homeDir },
      stdio: ['ignore', apiLogFd, apiLogFd],
      detached: true,
    });

    webChild = spawn(process.execPath, [webEntry], {
      cwd: webCwd,
      env: {
        ...process.env,
        UJIMA_HOME: homeDir,
        UJIMA_PORT: process.env.UJIMA_PORT ?? String(DEFAULT_BIND_PORT),
        PORT: webPort,
        HOSTNAME: process.env.WEB_HOST ?? '127.0.0.1',
        NODE_PATH: buildPackagedWebNodePath(webRuntimeDir, process.env.NODE_PATH),
      },
      stdio: ['ignore', webLogFd, webLogFd],
      detached: true,
    });
  } finally {
    closeSync(apiLogFd);
    closeSync(webLogFd);
  }

  // Write PID file for ujima stop
  const pidData: PidFileData = {
    api: apiChild.pid,
    web: webChild.pid,
    timestamp: new Date().toISOString(),
  };
  writeFileSync(autoStartupPidFile(), JSON.stringify(pidData), 'utf8');

  // Unref so the parent can exit independently
  apiChild.unref();
  webChild.unref();

  const webUrl = buildWebUrl();
  const [apiReady, webReady] = await Promise.all([
    waitForHttpReady(`${baseUrl()}/health`, BACKGROUND_READY_TIMEOUT_MS),
    waitForHttpReady(webUrl, BACKGROUND_READY_TIMEOUT_MS),
  ]);

  if (!apiReady || !webReady) {
    process.stdout.write(
      chalk.yellow('⚠') +
        chalk.bold(' Ujima is still starting.') +
        chalk.gray(' Logs: ') +
        chalk.cyan(autoStartupLogDir()) +
        '\n',
    );
    process.stdout.write(chalk.gray('  Stop: ') + chalk.cyan('ujima stop') + '\n');
    return;
  }

  process.stdout.write(
    chalk.green('✓') +
      chalk.bold(' Ujima is running in the background at ') +
      chalk.cyan.underline(webUrl) +
      chalk.gray(' (PID ') +
      chalk.cyan(String(apiChild.pid)) +
      chalk.gray(')\n'),
  );
  if ((await currentOnboardingStatus()) === 'pending') {
    process.stdout.write(
      `  Finish setup in your browser: ${chalk.cyan.underline(landingUrl(webUrl, 'pending'))}\n`,
    );
  }
  process.stdout.write(
    chalk.gray('  Logs: ') + chalk.cyan(autoStartupLogDir()) + '\n',
  );
  process.stdout.write(
    chalk.gray('  Stop: ') + chalk.cyan('ujima stop') + '\n',
  );
}

/** Remove the PID file only if it still describes this supervisor. */
function removeOwnPidFile(): void {
  const pidFile = autoStartupPidFile();
  try {
    const data = JSON.parse(readFileSync(pidFile, 'utf8')) as PidFileData;
    if (data.supervisor === process.pid) unlinkSync(pidFile);
  } catch {
    // already gone or unreadable — nothing to clean up
  }
}

async function cmdStartPackaged(runtimeDir: string, argv: string[], explicitStartupFlag: boolean): Promise<void> {
  const opts = parseStartArgv(argv);

  await preflightStart(argv);
  await maybeAskStartupPreference(explicitStartupFlag);

  if (opts.background) {
    await startBackground(runtimeDir, opts);
    return;
  }

  printSplash();
  const apiEntry = join(runtimeDir, 'api', 'main.js');
  const webRuntimeDir = join(runtimeDir, 'web');
  const webEntry = resolveWebServerEntry(webRuntimeDir);
  if (!webEntry) {
    process.stderr.write(
      `ujima start: web server entry not found under ${webRuntimeDir}\n`,
    );
    process.exit(1);
  }

  const homeDir = resolveHomeDir();
  mkdirSync(homeDir, { recursive: true });
  const webPort = process.env.WEB_PORT ?? DEFAULT_WEB_PORT;
  const webCwd = resolveWebServerCwd(webRuntimeDir, webEntry);

  printReadyLine('Starting Ujima');
  printInfoRow('Mode:', 'packaged API + web UI', { dim: true });

  const apiChild = spawn(process.execPath, [apiEntry, ...opts.passthrough], {
    env: { ...process.env, UJIMA_HOME: homeDir },
    stdio: 'inherit',
  });

  const webChild = spawn(process.execPath, [webEntry], {
    cwd: webCwd,
    env: {
      ...process.env,
      UJIMA_HOME: homeDir,
      UJIMA_PORT: process.env.UJIMA_PORT ?? String(DEFAULT_BIND_PORT),
      PORT: webPort,
      HOSTNAME: process.env.WEB_HOST ?? '127.0.0.1',
      NODE_PATH: buildPackagedWebNodePath(webRuntimeDir, process.env.NODE_PATH),
    },
    stdio: 'inherit',
  });

  // Same PID file as --background so `ujima stop` works for foreground runs too.
  const pidData: PidFileData = {
    api: apiChild.pid,
    web: webChild.pid,
    supervisor: process.pid,
    timestamp: new Date().toISOString(),
  };
  writeFileSync(autoStartupPidFile(), JSON.stringify(pidData), 'utf8');
  process.on('exit', removeOwnPidFile);

  const supervised = [
    { child: apiChild, label: 'API' },
    { child: webChild, label: 'web UI' },
  ];

  void announceWhenReady({
    argv,
    apiHealthUrl: `${baseUrl()}/health`,
    onboardingStatus: currentOnboardingStatus,
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const { child } of supervised) {
      if (child.exitCode === null && !child.killed) child.kill(signal);
    }
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  const exitCode = await superviseChildren(supervised, {
    isGracefulShutdown: () => shuttingDown,
  });
  removeOwnPidFile();
  process.exit(exitCode);
}

async function cmdStartMonorepo(root: string, argv: string[]): Promise<void> {
  const { passthrough } = parseStartArgv(argv);
  printSplash();
  printReadyLine('Starting Ujima');
  printInfoRow('Mode:', `monorepo dev (${root})`, { dim: true });

  void announceWhenReady({
    argv,
    apiHealthUrl: `${baseUrl()}/health`,
    onboardingStatus: currentOnboardingStatus,
  });

  const child = spawn('bun', ['run', 'dev', ...passthrough], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env },
  });

  return new Promise<void>((resolvePromise) => {
    child.on('error', (err) => {
      process.stderr.write(`ujima start error: ${err.message}\n`);
      process.exit(1);
    });

    child.on('exit', (code, signal) => {
      if (signal) {
        process.stdout.write(`\nujima start process terminated by signal ${signal}\n`);
        process.exit(128);
      }
      process.exit(code ?? 0);
      resolvePromise();
    });
  });
}

/** Send SIGTERM; "already gone" counts as stopped. Returns false only on a real failure. */
function signalPid(pid: number): 'stopped' | 'gone' | 'failed' {
  try {
    process.kill(pid, 'SIGTERM');
    process.stdout.write(chalk.gray('  Stopped PID ') + chalk.cyan(String(pid)) + '\n');
    return 'stopped';
  } catch (err: unknown) {
    const nodeErr = err as NodeJS.ErrnoException;
    if (nodeErr.code === 'ESRCH') {
      process.stdout.write(
        chalk.gray('  PID ') + chalk.cyan(String(pid)) + chalk.gray(' was already stopped') + '\n',
      );
      return 'gone';
    }
    process.stderr.write(
      chalk.yellow('⚠') +
        chalk.yellow(' Could not stop PID ') +
        chalk.yellow(String(pid)) +
        chalk.gray(': ' + nodeErr.message) +
        '\n',
    );
    return 'failed';
  }
}

async function cmdStop(): Promise<void> {
  const pidFile = autoStartupPidFile();
  if (!existsSync(pidFile)) {
    process.stderr.write(
      chalk.yellow('⚠') +
        chalk.bold(' Ujima is not running') +
        chalk.gray(' (no PID file found at ' + pidFile + ')') +
        '\n',
    );
    process.exit(1);
  }

  let pidData: PidFileData;
  try {
    const raw = readFileSync(pidFile, 'utf8');
    pidData = JSON.parse(raw) as PidFileData;
  } catch {
    process.stderr.write(
      chalk.red('✗') +
        chalk.bold(' Failed to read PID file') +
        chalk.gray(': ' + pidFile) +
        '\n',
    );
    process.exit(1);
  }

  let targets = pidsToStop(pidData);
  if (targets.length === 0) {
    process.stderr.write(
      chalk.yellow('⚠') +
        chalk.bold(' No PIDs found in PID file') +
        '\n',
    );
    unlinkSync(pidFile);
    process.exit(1);
  }

  process.stdout.write(chalk.bold('Stopping Ujima...') + '\n');

  let stoppedCount = 0;
  const supervisor = pidData.supervisor;
  if (supervisor !== undefined && targets[0] === supervisor) {
    // The foreground supervisor stops its own children on SIGTERM.
    const result = signalPid(supervisor);
    if (result === 'stopped') stoppedCount++;
    // A dead supervisor can leave orphaned children behind; stop those directly.
    targets = result === 'gone' ? pidsToStop({ api: pidData.api, web: pidData.web }) : [];
  }
  for (const pid of targets) {
    if (signalPid(pid) !== 'failed') stoppedCount++;
  }

  // Clean up PID file
  try {
    unlinkSync(pidFile);
  } catch {
    // file may already be gone — fine
  }

  if (stoppedCount > 0) {
    process.stdout.write(chalk.green('✓') + chalk.bold(' Ujima stopped') + '\n');
  } else {
    process.stdout.write(
      chalk.yellow('⚠') + chalk.bold(' No running processes were found') + '\n',
    );
  }
}

async function cmdStart(argv: string[]): Promise<void> {
  const explicitStartupFlag =
    argv.includes('--register-startup') || argv.includes('--unregister-startup');

  // Handle --register-startup and --unregister-startup explicitly
  if (argv.includes('--register-startup')) {
    const result = registerStartup();
    if (result.success) {
      process.stdout.write(
        chalk.green('✓') +
          chalk.bold(' Registered Ujima to start automatically on boot') +
          '\n',
      );
    } else {
      process.stderr.write(
        chalk.red('✗') +
          chalk.bold(' Failed to register auto-startup') +
          chalk.gray(': ' + (result.error ?? 'unknown error')) +
          '\n',
      );
    }
    // Remove the flag so it doesn't interfere with the daemon
    argv = argv.filter((a) => a !== '--register-startup');
  }

  if (argv.includes('--unregister-startup')) {
    const result = unregisterStartup();
    if (result.success) {
      process.stdout.write(
        chalk.green('✓') +
          chalk.bold(' Removed Ujima from system startup') +
          '\n',
      );
    } else {
      process.stderr.write(
        chalk.red('✗') +
          chalk.bold(' Failed to remove auto-startup') +
          chalk.gray(': ' + (result.error ?? 'unknown error')) +
          '\n',
      );
    }
    // Remove the flag so it doesn't interfere with the daemon
    argv = argv.filter((a) => a !== '--unregister-startup');
  }

  // Then the freshness prompt — never in dev mode (running from a repo
  // checkout) and never when running from a packaged self-update script.
  await maybeOfferUpdate(argv);

  const packagedRuntime = resolvePackagedRuntimeDir(__dirname);
  if (packagedRuntime) {
    await cmdStartPackaged(packagedRuntime, argv, explicitStartupFlag);
    return;
  }

  const root = findMonorepoRoot();
  if (!root) {
    process.stderr.write(
      'ujima start: no packaged runtime found and not inside the Ujima monorepo.\n' +
        'Install globally: npm install -g @ujima/agents\n' +
        'Or run from a clone of https://github.com/UjimaAgents/ujima-agents\n',
    );
    process.exit(1);
  }

  await cmdStartMonorepo(root, argv);
}

function printUsage(): void {
  const version = getLocalVersion();
  printSplash();
  printReadyLine(`Ujima CLI v${version}`);
  printInfoRow('Usage:', 'ujima <command> [options]');
  console.info(`   ${chalk.gray('↳')} ${chalk.white('Commands:')}`);
  printCommandRow('start', 'Start the local API daemon and web UI');
  printCommandRow('stop', 'Stop a running Ujima (foreground or background)');
  printCommandRow('init', 'Set up your organization, owner account, and project folder');
  printCommandRow('reset-password', 'Set a new password for an organization member');
  printCommandRow('update', 'Check for and install CLI updates');
  printCommandRow('startup', 'Manage automatic startup on boot');
  printCommandRow('help', 'Display help for a command');
  printInfoRow('More:', 'ujima help <command>  |  ujima <command> --help', { dim: true });
  console.info(`   ${chalk.gray('↳')} ${chalk.white('Environment:')}`);
  printInfoRow('UJIMA_HOME', '~/.ujima', { dim: true });
  printInfoRow('UJIMA_TOKEN', '$UJIMA_HOME/token', { dim: true });
  printInfoRow('UJIMA_BIND_HOST', '127.0.0.1', { dim: true });
  printInfoRow('UJIMA_PORT', '7511', { dim: true });
  printInfoRow('WEB_PORT', '3452', { dim: true });
}

function printCommandHelp(cmd: string): void {
  printSplash();
  switch (cmd) {
    case 'start':
      printReadyLine('Command: start');
      printInfoRow('Usage:', 'ujima start [options]');
      printInfoRow(
        'Description:',
        'Start the local API daemon and web UI.',
        { dim: true },
      );
      console.info(`   ${chalk.gray('↳')} ${chalk.white('Options:')}`);
      printInfoRow('--background, -b', 'Run in background (no terminal output)', { dim: true });
      printInfoRow('--no-open', 'Do not open the browser after start', { dim: true });
      printInfoRow('--register-startup', 'Register Ujima to start on system boot (otherwise asked once on first start)', { dim: true });
      printInfoRow('--unregister-startup', 'Remove Ujima from system startup', { dim: true });
      break;

    case 'init':
      printReadyLine('Command: init');
      printInfoRow('Usage:', 'ujima init [options]');
      printInfoRow(
        'Description:',
        'Onboard a new organization, owner, and workspace against a running API.',
        { dim: true },
      );
      printInfoRow(
        'Note:',
        'Run "ujima start" first (in a separate terminal) to start the API daemon, then run init.',
        { dim: true },
      );
      printInfoRow(
        'Interactive:',
        'In a terminal, init asks for anything you leave out. Flags skip those questions.',
        { dim: true },
      );
      console.info(`   ${chalk.gray('↳')} ${chalk.white('Options:')}`);
      printInfoRow('--name, -n', 'Organization name', { dim: true });
      printInfoRow('--owner, -o', 'Owner display name', { dim: true });
      printInfoRow('--owner-email, -e', 'Owner email address', { dim: true });
      printInfoRow('--owner-password, -p', 'Owner password (min 8 chars). Use -p - to read from stdin or prompt.', { dim: true });
      printInfoRow('--prompt-password', 'Prompt for password securely (hidden input)', { dim: true });
      printInfoRow('--workspace, -w', 'Project folder (must be an existing directory)', { dim: true });
      printInfoRow('--config, -c', 'Path to ujima.config.ts', { dim: true });
      printInfoRow('--provider', 'name=key (repeatable; prefer the prompt to keep keys out of shell history)', { dim: true });
      printInfoRow('Non-interactive:', 'all of --name, --owner, --owner-email, --owner-password, --workspace are required', { dim: true });
      break;

    case 'reset-password':
      printReadyLine('Command: reset-password');
      printInfoRow('Usage:', 'ujima reset-password --email <email>');
      printInfoRow(
        'Description:',
        'Set a new password for a member of this Ujima. Asks for the new password twice (hidden), or reads it from piped stdin.',
        { dim: true },
      );
      console.info(`   ${chalk.gray('↳')} ${chalk.white('Options:')}`);
      printInfoRow('--email, -e', 'Email address of the account (required)', { dim: true });
      printInfoRow('Example:', 'echo "new-password" | ujima reset-password --email alex@example.com', { dim: true });
      break;

    case 'stop':
      printReadyLine('Command: stop');
      printInfoRow('Usage:', 'ujima stop');
      printInfoRow(
        'Description:',
        'Stop a running Ujima (foreground or background).',
        { dim: true },
      );
      break;

    case 'update':
      printReadyLine('Command: update');
      printInfoRow('Usage:', 'ujima update [options]');
      printInfoRow('Description:', 'Check npm and install @ujima/agents updates.', { dim: true });
      console.info(`   ${chalk.gray('↳')} ${chalk.white('Options:')}`);
      printInfoRow('--check-only', 'Check without installing', { dim: true });
      printInfoRow('--force', 'Re-install even if up to date', { dim: true });
      break;

    case 'startup':
      printReadyLine('Command: startup');
      printInfoRow('Usage:', 'ujima startup <subcommand>');
      printInfoRow(
        'Description:',
        'Manage automatic startup so Ujima runs when your system boots.',
        { dim: true },
      );
      console.info(`   ${chalk.gray('↳')} ${chalk.white('Subcommands:')}`);
      printInfoRow('register', 'Register Ujima to start on system boot (launchd/systemd/Registry)', { dim: true });
      printInfoRow('unregister', 'Remove Ujima from system startup', { dim: true });
      printInfoRow('status', 'Check whether Ujima is registered to start on boot', { dim: true });
      break;

    default:
      process.stderr.write(`ujima help: unknown command "${cmd}"\n`);
      printUsage();
      process.exit(2);
  }
}

interface UpdateCheckCache {
  checkedAt: string;
  latest: string;
}

function updateCheckCachePath(): string {
  return join(resolveHomeDir(), 'update-check.json');
}

function writeUpdateCheckCache(latest: string): void {
  try {
    mkdirSync(resolveHomeDir(), { recursive: true });
    const next: UpdateCheckCache = {
      checkedAt: new Date().toISOString(),
      latest,
    };
    writeFileSync(updateCheckCachePath(), JSON.stringify(next, null, 2));
  } catch {
    // best-effort cache write
  }
}

function npmExecutablePath(): string {
  return join(dirname(process.execPath), process.platform === 'win32' ? 'npm.cmd' : 'npm');
}

function nodeGlobalPrefixPath(): string {
  return process.platform === 'win32' ? dirname(process.execPath) : dirname(dirname(process.execPath));
}

async function maybeOfferUpdate(argv: string[]): Promise<void> {
  if (isDevMode()) return;
  if (resolvePackagedRuntimeDir(__dirname) === null) return;
  if (argv.includes('--no-update-check')) return;
  const local = getLocalVersion();
  const latest = await fetchLatestVersionCached();
  if (!latest) return;
  if (compareVersions(latest, local) <= 0) return;
  if (!process.stdin.isTTY) {
    process.stdout.write(
      `A new version of @ujima/agents is available: ${latest} (installed: ${local}). Run: ujima update\n`,
    );
    return;
  }
  process.stdout.write(
    `\nA new version of @ujima/agents is available: ${chalk.green(latest)} (installed: ${local}).\n`,
  );
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let answer = 'y';
  try {
    answer = (await rl.question('Update now? [Y/n] ')).trim().toLowerCase();
  } finally {
    rl.close();
  }
  if (answer === 'n' || answer === 'no') return;
  await runNpmGlobalInstall(latest);
  process.stdout.write(`Updated to ${latest}. Re-running ujima start…\n`);
  const child = spawn('ujima', ['start', ...argv], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  await new Promise<void>((resolveExit) => {
    child.on('exit', (code) => {
      process.exit(code ?? 0);
      resolveExit();
    });
  });
}

async function fetchLatestVersionCached(): Promise<string | null> {
  const cachePath = updateCheckCachePath();
  const TTL_MS = 24 * 60 * 60 * 1000;
  try {
    const raw = readFileSync(cachePath, 'utf8');
    const parsed = JSON.parse(raw) as UpdateCheckCache;
    const age = Date.now() - Date.parse(parsed.checkedAt);
    if (Number.isFinite(age) && age >= 0 && age < TTL_MS) return parsed.latest;
  } catch {
    // No cache; fall through.
  }
  try {
    const res = await fetch('https://registry.npmjs.org/@ujima/agents/latest', {
      headers: { 'user-agent': 'ujima-cli-update-check' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: unknown };
    if (typeof data.version !== 'string') return null;
    writeUpdateCheckCache(data.version);
    return data.version;
  } catch {
    return null;
  }
}

async function runNpmGlobalInstall(version: string): Promise<void> {
  await new Promise<void>((resolveExit, rejectExit) => {
    const child = spawn(npmExecutablePath(), ['install', '-g', '--prefix', nodeGlobalPrefixPath(), `@ujima/agents@${version}`], {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    child.on('error', (err) => rejectExit(err));
    child.on('exit', (code) => {
      if (code === 0) resolveExit();
      else rejectExit(new Error(`npm install exited ${code ?? 'null'}`));
    });
  });
}

async function cmdUpdate(argv: string[]): Promise<void> {
  const checkOnly = argv.includes('--check-only');
  const force = argv.includes('--force');

  const localVersion = getLocalVersion();
  process.stdout.write(`Current version: v${localVersion}\n`);
  process.stdout.write('Checking npm registry for updates…\n');

  let latestVersion = '';
  try {
    const res = await fetch('https://registry.npmjs.org/@ujima/agents/latest', {
      headers: { 'User-Agent': 'ujima-cli-update' },
    });
    if (!res.ok) {
      throw new Error(`Registry returned status ${res.status}`);
    }
    const data = (await res.json()) as { version: string };
    latestVersion = data.version;
    writeUpdateCheckCache(latestVersion);
  } catch (err) {
    process.stderr.write(
      `ujima update: Failed to contact the npm registry. Ensure you have an internet connection.\n` +
        `Details: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  }

  process.stdout.write(`Latest version available: v${latestVersion}\n`);

  const isNewer = compareVersions(latestVersion, localVersion) > 0;

  if (!isNewer && !force) {
    process.stdout.write('Ujima Agents CLI is already up-to-date!\n');
    return;
  }

  if (isNewer) {
    process.stdout.write(`\nA new version of Ujima Agents is available: v${latestVersion} (installed: v${localVersion})\n`);
  } else if (force) {
    process.stdout.write('\nForce-update requested.\n');
  }

  if (checkOnly) {
    process.stdout.write("Run 'ujima update' to install the latest version.\n");
    return;
  }

  const monorepoRoot = findMonorepoRoot(__dirname);
  if (monorepoRoot) {
    process.stdout.write(
      `ujima update: You are running the CLI in monorepo development mode (${monorepoRoot}).\n` +
        `Skipping global self-update to avoid clobbering development builds. Run 'bun run build' or updates locally.\n`,
    );
    return;
  }

  process.stdout.write(`Updating Ujima Agents globally to v${latestVersion} via npm…\n`);

  const child = spawn(npmExecutablePath(), ['install', '-g', '--prefix', nodeGlobalPrefixPath(), `@ujima/agents@${latestVersion}`], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

  return new Promise<void>((resolvePromise) => {
    child.on('error', (err) => {
      process.stderr.write(
        `ujima update error: failed to execute npm install. Details: ${err.message}\n` +
          `Please run: npm install -g @ujima/agents\n`,
      );
      process.exit(1);
    });

    child.on('exit', (code) => {
      if (code === 0) {
        process.stdout.write(`\nSuccessfully updated Ujima Agents to v${latestVersion}!\n`);
        resolvePromise();
      } else {
        process.stderr.write(
          `\nnpm install exited with error code ${code}.\n` +
            `If this is a permission error, please run:\n` +
            `  ${process.platform === 'win32' ? 'Start a terminal as Administrator and run: npm install -g @ujima/agents' : 'sudo npm install -g @ujima/agents'}\n`,
        );
        process.exit(code ?? 1);
      }
    });
  });
}

async function cmdStartup(argv: string[]): Promise<void> {
  const subcommand = argv[0];
  switch (subcommand) {
    case 'register': {
      const result = registerStartup();
      if (result.success) {
        writePreferences(resolveHomeDir(), { startupPromptAnswered: true });
        process.stdout.write(
          chalk.green('✓') + chalk.bold(' Registered Ujima to start automatically on boot') + '\n',
        );
      } else {
        process.stderr.write(
          chalk.red('✗') + chalk.bold(' Failed to register Ujima for automatic startup') +
          chalk.gray(': ' + (result.error ?? 'unknown error')) + '\n',
        );
        process.exit(1);
      }
      break;
    }
    case 'unregister': {
      const result = unregisterStartup();
      if (result.success) {
        writePreferences(resolveHomeDir(), { startupPromptAnswered: true });
        process.stdout.write(
          chalk.green('✓') + chalk.bold(' Removed Ujima from system startup') + '\n',
        );
      } else {
        process.stderr.write(
          chalk.red('✗') + chalk.bold(' Failed to remove Ujima from system startup') +
          chalk.gray(': ' + (result.error ?? 'unknown error')) + '\n',
        );
        process.exit(1);
      }
      break;
    }
    case 'status': {
      const registered = isStartupRegistered();
      if (registered) {
        process.stdout.write(
          chalk.green('✓') + chalk.bold(' Ujima is registered to start automatically on boot') + '\n',
        );
      } else {
        process.stdout.write(
          chalk.yellow('○') + chalk.bold(' Ujima is not registered for automatic startup') + '\n' +
          chalk.gray('  Run: ujima startup register') + '\n',
        );
      }
      break;
    }
    default:
      process.stderr.write(
        `ujima startup: unknown subcommand "${subcommand}". Use: register, unregister, or status.\n`,
      );
      printCommandHelp('startup');
      process.exit(2);
  }
}

/** Exported for testing. */
export { cmdStartup };

export async function main(): Promise<void> {
  const [, , command, ...rest] = process.argv;

  // Handle global help
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    if (command === 'help' && rest[0]) {
      printCommandHelp(rest[0]);
    } else {
      printUsage();
    }
    return;
  }

  // Handle command-specific help like: ujima start --help, ujima start -h
  if (rest.includes('--help') || rest.includes('-h')) {
    printCommandHelp(command);
    return;
  }

  switch (command) {
    case 'start':
      await cmdStart(rest);
      return;
    case 'stop':
      await cmdStop();
      return;
    case 'init':
      await cmdInit(rest);
      return;
    case 'reset-password':
      await cmdResetPassword(rest);
      return;
    case 'update':
      await cmdUpdate(rest);
      return;
    case 'startup':
      await cmdStartup(rest);
      return;
    default:
      process.stderr.write(`ujima: unknown command "${command}"\n`);
      printUsage();
      process.exit(2);
  }
}

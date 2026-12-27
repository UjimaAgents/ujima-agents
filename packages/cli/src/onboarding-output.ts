import chalk from 'chalk';

const DEFAULT_WEB_PORT = '3452';

export function webBaseUrl(): string {
  return `http://localhost:${process.env.WEB_PORT ?? DEFAULT_WEB_PORT}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export function describeTeam(agents: string[], channels: string[]): string {
  const agentPart =
    agents.length === 0 ? 'No agents yet' : `${plural(agents.length, 'agent')} (${agents.join(', ')})`;
  const channelPart = channels.map((name) => (name.startsWith('#') ? name : `#${name}`)).join(', ');
  return channelPart ? `${agentPart}, ${channelPart}` : agentPart;
}

/**
 * Human summary of a successful POST /api/onboarding response.
 * Never includes the session token or any other secret from the body.
 */
export function formatOnboardingSuccess(
  responseText: string,
  fallback: { organizationName: string; ownerEmail: string; workspaceRoot: string },
  webUrl = webBaseUrl(),
): string[] {
  let body: Record<string, unknown> | null = null;
  try {
    body = asRecord(JSON.parse(responseText));
  } catch {
    body = null;
  }
  const organization = asRecord(body?.organization);
  const team = asRecord(body?.team);
  const auth = asRecord(body?.auth);
  const user = asRecord(auth?.user);

  const orgName =
    typeof organization?.name === 'string' ? organization.name : fallback.organizationName;
  const ownerEmail = typeof user?.email === 'string' ? user.email : fallback.ownerEmail;
  const folder =
    typeof team?.workspaceRoot === 'string' ? team.workspaceRoot : fallback.workspaceRoot;

  const lines = [
    `${chalk.green('✓')} ${chalk.bold(`Organization "${orgName}" created`)}`,
    `  ${chalk.gray('Owner'.padEnd(9))} ${ownerEmail}`,
    `  ${chalk.gray('Folder'.padEnd(9))} ${folder}`,
  ];
  if (team) {
    lines.push(
      `  ${chalk.gray('Team'.padEnd(9))} ${describeTeam(stringArray(team.agents), stringArray(team.channels))}`,
    );
  }
  lines.push(`Open ${chalk.cyan.underline(webUrl)} and sign in with ${ownerEmail}.`);
  return lines;
}

/** Pull a readable message out of an API error body ({ message } / { error }) or fall back to raw text. */
export function extractErrorMessage(bodyText: string, status?: number): string {
  try {
    const parsed = asRecord(JSON.parse(bodyText));
    if (parsed) {
      if (typeof parsed.error === 'string' && parsed.error) return parsed.error;
      if (typeof parsed.message === 'string' && parsed.message) return parsed.message;
      const nested = asRecord(parsed.error);
      if (nested && typeof nested.message === 'string') return nested.message;
    }
  } catch {
    // not JSON
  }
  const trimmed = bodyText.trim();
  if (trimmed) return trimmed;
  return status ? `HTTP ${status}` : 'unknown error';
}

export interface FailureOutput {
  message: string;
  hint?: string;
}

export function describeOnboardingFailure(opts: {
  status: number;
  bodyText: string;
  ownerEmail: string;
  webUrl?: string;
}): FailureOutput {
  const webUrl = opts.webUrl ?? webBaseUrl();
  const message = extractErrorMessage(opts.bodyText, opts.status);
  if (opts.status === 409) {
    return {
      message,
      hint:
        `This Ujima already has an organization. Sign in at ${webUrl}/login.\n` +
        `Forgot the password? Run: ujima reset-password --email ${opts.ownerEmail}`,
    };
  }
  if (opts.status === 401) {
    return {
      message,
      hint: 'The daemon token was rejected. Restart Ujima (ujima stop, then ujima start) and try again.',
    };
  }
  // 400: the validation message itself is the actionable part.
  return { message };
}

export function formatFailureLines(failure: FailureOutput, title = 'Setup failed'): string[] {
  const lines = [`${chalk.red('✗')} ${chalk.bold(`${title}:`)} ${failure.message}`];
  if (failure.hint) {
    for (const line of failure.hint.split('\n')) lines.push(`  ${line}`);
  }
  return lines;
}

export function describeResetPasswordFailure(status: number, bodyText: string): FailureOutput {
  const message = extractErrorMessage(bodyText, status);
  if (status === 404) {
    // Fastify's default 404 means the running daemon predates this command.
    if (/route .* not found/i.test(bodyText)) {
      return {
        message: 'the running Ujima does not support password reset yet',
        hint: 'Update Ujima (ujima update), then restart it: ujima stop && ujima start',
      };
    }
    return { message, hint: 'Use the email address you signed up with during setup.' };
  }
  if (status === 401) {
    return {
      message,
      hint: 'The daemon token was rejected. Restart Ujima (ujima stop, then ujima start) and try again.',
    };
  }
  return { message };
}

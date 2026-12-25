import { describe, expect, it } from 'vitest';
import { stripAnsi } from './cli-branding.js';
import { formatCliError, nodeVersionError } from './cli-guard.js';
import {
  describeOnboardingFailure,
  describeResetPasswordFailure,
  describeTeam,
  extractErrorMessage,
  formatFailureLines,
  formatOnboardingSuccess,
} from './onboarding-output.js';

const WEB = 'http://localhost:3452';

const response = {
  organization: { id: 'org_1', name: 'Acme Engineering' },
  members: [],
  channels: [],
  team: {
    name: 'Acme',
    workspaceRoot: '/Users/alex/code/acme',
    roles: ['engineer'],
    agents: ['Ada'],
    channels: ['general'],
  },
  auth: { authenticated: true, user: { email: 'alex@example.com' } },
  sessionToken: 'super-secret-session-token',
};

describe('formatOnboardingSuccess', () => {
  const fallback = { organizationName: 'X', ownerEmail: 'x@example.com', workspaceRoot: '/x' };

  it('prints a summary and never the session token', () => {
    const lines = formatOnboardingSuccess(JSON.stringify(response), fallback, WEB).map(stripAnsi);
    const out = lines.join('\n');
    expect(out).not.toContain('super-secret-session-token');
    expect(lines[0]).toBe('✓ Organization "Acme Engineering" created');
    expect(out).toContain('Owner     alex@example.com');
    expect(out).toContain('Folder    /Users/alex/code/acme');
    expect(out).toContain('Team      1 agent (Ada), #general');
    expect(lines.at(-1)).toBe(`Open ${WEB} and sign in with alex@example.com.`);
  });

  it('falls back to request values when the body is not JSON', () => {
    const out = formatOnboardingSuccess('not json', fallback, WEB).map(stripAnsi).join('\n');
    expect(out).toContain('Organization "X" created');
    expect(out).toContain('x@example.com');
  });

  it('describes teams', () => {
    expect(describeTeam(['A', 'B'], ['#general', 'random'])).toBe('2 agents (A, B), #general, #random');
    expect(describeTeam([], [])).toBe('No agents yet');
  });
});

describe('failure output', () => {
  it('extracts message or error from JSON bodies', () => {
    expect(extractErrorMessage('{"code":"ERR","message":"bad email"}')).toBe('bad email');
    expect(extractErrorMessage('{"error":"nope"}')).toBe('nope');
    expect(extractErrorMessage('plain text')).toBe('plain text');
    expect(extractErrorMessage('', 500)).toBe('HTTP 500');
  });

  it('gives a sign-in / reset hint on 409', () => {
    const failure = describeOnboardingFailure({
      status: 409,
      bodyText: '{"code":"ERR_CONFLICT","message":"Onboarding is already complete or in progress."}',
      ownerEmail: 'alex@example.com',
      webUrl: WEB,
    });
    const out = formatFailureLines(failure).map(stripAnsi).join('\n');
    expect(out).toContain('✗ Setup failed: Onboarding is already complete or in progress.');
    expect(out).toContain(`Sign in at ${WEB}/login`);
    expect(out).toContain('ujima reset-password --email alex@example.com');
  });

  it('shows the validation message on 400', () => {
    const failure = describeOnboardingFailure({
      status: 400,
      bodyText: '{"message":"ownerPassword must be at least 8 characters"}',
      ownerEmail: 'a@b.co',
    });
    expect(failure).toEqual({ message: 'ownerPassword must be at least 8 characters' });
  });

  it('distinguishes an old daemon from an unknown email on reset 404', () => {
    expect(describeResetPasswordFailure(404, '{"error":"No member with that email"}').message).toBe(
      'No member with that email',
    );
    expect(
      describeResetPasswordFailure(
        404,
        '{"message":"Route POST:/api/auth/reset-owner-password not found","error":"Not Found","statusCode":404}',
      ).message,
    ).toMatch(/does not support/);
  });
});

describe('cli-guard', () => {
  it('prefixes errors exactly once', () => {
    expect(formatCliError(new Error('ujima init: --name is required'))).toBe('ujima init: --name is required');
    expect(formatCliError(new Error('ujima: no token found'))).toBe('ujima: no token found');
    expect(formatCliError(new Error('boom'))).toBe('ujima: boom');
  });

  it('checks the Node.js major version', () => {
    expect(nodeVersionError('20.11.0')).toBeNull();
    expect(nodeVersionError('22.1.0')).toBeNull();
    expect(nodeVersionError('18.19.0')).toBe(
      'Ujima needs Node.js 20 or newer (you have v18.19.0). Install from https://nodejs.org',
    );
  });
});

import { describe, expect, it } from 'vitest';
import { childProcessEnv, redactSecrets, toAuditValue } from './secrets.js';

describe('childProcessEnv', () => {
  it.each([
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'OPENAI_API_KEY_2',
    'openai_api_key',
    'OPENAI_KEY',
    'UJIMA_TOKEN',
    'UJIMA_LICENSE',
    'UJIMA_CODEX_ACCESS_TOKEN',
    'CHATGPT_ACCESS_TOKEN',
    'WEB_SEARCH_PRIMARY_API_KEY',
    'FEISHU_APP_SECRET',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_SESSION_TOKEN',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'PGPASSWORD',
    'GITHUB_PAT',
    'NPM_CONFIG__AUTHTOKEN',
    'npm_config_//registry.npmjs.org/:_authToken',
    'SLACK_WEBHOOK_URL',
  ])('drops %s', (name) => {
    expect(childProcessEnv({ [name]: 'x' })).toEqual({});
  });

  it('drops a secret under a plain name', () => {
    expect(
      childProcessEnv({
        DATABASE_URL: 'postgres://app:hunter2@db/app',
        MY_SETTING: 'sk-proj-abcdefghijklmnopqrstuvwx',
        SITE_URL: 'https://example.com:8080/a@b',
      }),
    ).toEqual({ SITE_URL: 'https://example.com:8080/a@b' });
  });

  it('keeps what commands need to work', () => {
    const env = {
      PATH: '/usr/bin',
      HOME: '/home/me',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'C',
      HTTPS_PROXY: 'http://user:pass@proxy:3128',
      no_proxy: 'localhost',
      SSH_AUTH_SOCK: '/tmp/agent',
      GIT_ASKPASS: '/usr/bin/askpass',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.extraHeader',
      GIT_CONFIG_VALUE_0: 'Authorization: Bearer abcdefghijklmnop',
      GOPROXY: 'https://me:pw@go.example.com',
      PIP_INDEX_URL: 'https://me:pw@pip.example.com/simple',
      JAVA_HOME: '/jdk',
      VIRTUAL_ENV: '/venv',
      NODE_OPTIONS: '--max-old-space-size=4096',
      CARGO_HOME: '/cargo',
      TOKENIZERS_PARALLELISM: 'false',
      LM_LICENSE_FILE: '/opt/license.dat',
      AWS_PROFILE: 'dev',
      UJIMA_HOME: '/home/me/.ujima',
    };
    expect(childProcessEnv(env)).toEqual(env);
  });
});

describe('redactSecrets', () => {
  it('hides values under secret names at any depth', () => {
    expect(
      redactSecrets({
        apiKey: 'a',
        client_secret: 'b',
        headers: { 'X-Api-Key': 'c', Authorization: 'd' },
        list: [{ accessToken: 'e' }],
        maxTokens: 5,
        issue_key: 'UJ-1',
      }),
    ).toEqual({
      apiKey: '***',
      client_secret: '***',
      headers: { 'X-Api-Key': '***', Authorization: '***' },
      list: [{ accessToken: '***' }],
      maxTokens: 5,
      issue_key: 'UJ-1',
    });
  });

  it.each([
    'export OPENAI_API_KEY=hunter2-value',
    'curl -H "Authorization: Bearer hunter2-value" https://x.test',
    "curl -H 'x-api-key: hunter2-value' https://x.test",
    'mysql --password hunter2-value',
    'mysql --password=hunter2-value',
    'git clone https://me:hunter2-value@host/x.git',
    '{"client_secret": "hunter2-value"}',
    "PASSWORD='hunter2-value two' ./run",
    'echo sk-proj-hunter2-valueabcdefghijkl',
    'echo ghp_hunter2valueabcdefghijklmnopqrstu',
    '-----BEGIN RSA PRIVATE KEY-----\nhunter2-value\n-----END RSA PRIVATE KEY-----',
    '-----BEGIN PRIVATE KEY-----\nhunter2-value',
  ])('hides the secret inside text: %s', (text) => {
    const redacted = redactSecrets({ command: text }) as { command: string };
    expect(redacted.command).not.toMatch(/hunter2/);
    expect(redacted.command).toContain('***');
  });

  it('leaves ordinary text alone', () => {
    const text = 'const tokens = count(words); // see https://x.test:80/a?b=c and the secretary: Ann';
    expect(redactSecrets(text)).toBe(text);
  });
});

describe('toAuditValue', () => {
  it('caps long text, long lists and deep objects', () => {
    const value = toAuditValue({
      content: 'a'.repeat(5_000_000),
      edits: Array.from({ length: 50_000 }, () => ({ newString: 'some text' })),
      last: 'b'.repeat(5_000),
    });
    expect(JSON.stringify(value).length).toBeLessThan(20_000);
    expect((value as { content: string }).content).toMatch(/^a+… \[4998000 more characters\]$/);
  });

  it('does not leave half a secret at the cut', () => {
    const value = toAuditValue(`${'a '.repeat(995)}sk-proj-hunter2-valueabcdefghijkl`);
    expect(value).not.toMatch(/sk-/);
  });
});

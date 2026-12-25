import { expect, it } from 'vitest';
import { formatPathEscapeError } from './path-escape.js';

it('says that a role has no folder instead of calling the path an escape', () => {
  const message = formatPathEscapeError({
    requested: 'notes.txt',
    resolved: '/work/notes.txt',
    root: '/work',
    scopePaths: [],
    reason: 'scope',
  });
  expect(message).toMatch(/this role has no workspace folder.*workspace scopes/);
  expect(message).not.toContain('outside');
});

import { describe, expect, it } from 'vitest';
import { describeListenError } from '../src/listen-error';

describe('describeListenError', () => {
  it('explains EADDRINUSE with the port and recovery commands', () => {
    const err = Object.assign(new Error('listen EADDRINUSE: address already in use 127.0.0.1:7511'), {
      code: 'EADDRINUSE',
    });
    expect(describeListenError(err, 7511)).toBe(
      '✗ Port 7511 is already in use. Is Ujima already running? Try: ujima stop — or use another port: UJIMA_PORT=8080 ujima start',
    );
  });

  it('explains EACCES', () => {
    const err = Object.assign(new Error('listen EACCES'), { code: 'EACCES' });
    expect(describeListenError(err, 80)).toMatch(/^✗ Permission denied to listen on port 80\..*UJIMA_PORT=8080 ujima start$/);
  });

  it('returns null for other errors so they stay fatal', () => {
    expect(describeListenError(new Error('boom'), 7511)).toBeNull();
    expect(describeListenError(undefined, 7511)).toBeNull();
  });
});

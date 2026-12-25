import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { RealtimeService, orgRoom, threadRoom } from '../src/transport/realtime.js';

function connect() {
  const io = new EventEmitter();
  new RealtimeService(
    io as never,
    {
      getOrganization: (id: string) => (id === 'org-1' ? { id } : null),
      getThread: () => ({ id: 'thread-1' }),
    } as never,
  );
  const socket = Object.assign(new EventEmitter(), { join: vi.fn() });
  io.emit('connection', socket);
  return socket;
}

describe('realtime subscribe', () => {
  it('confirms a subscription after the rooms are joined, so a client can load without a gap', () => {
    const socket = connect();
    const confirm = vi.fn(() => {
      expect(socket.join.mock.calls.flat()).toEqual([orgRoom('org-1'), threadRoom('thread-1')]);
    });

    socket.emit('subscribe', { organizationId: 'org-1', threadIds: ['thread-1'] }, confirm);

    expect(confirm).toHaveBeenCalledWith({ ok: true });
  });

  it('reports a refused subscription and still accepts clients that ask for no answer', () => {
    const socket = connect();
    const errors = vi.fn();
    socket.on('error', errors);
    const confirm = vi.fn();

    socket.emit('subscribe', { organizationId: 'org-2' }, confirm);
    expect(confirm).toHaveBeenCalledWith({ ok: false, message: 'Organization not found: org-2' });

    socket.emit('subscribe', { organizationId: 'org-2' });
    expect(errors).toHaveBeenCalledTimes(2);
  });
});

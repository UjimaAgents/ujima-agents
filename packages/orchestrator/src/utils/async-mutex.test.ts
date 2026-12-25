import { describe, expect, it } from 'vitest';
import { AsyncMutex } from './async-mutex.js';

describe('AsyncMutex', () => {
  it('runs bodies for one key in order, also after a failure, and forgets the key when idle', async () => {
    const mutex = new AsyncMutex();
    const order: string[] = [];
    const failing = mutex.run('a', async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push('first');
      throw new Error('boom');
    });
    const second = mutex.run('a', async () => {
      order.push('second');
      return 2;
    });

    await expect(failing).rejects.toThrow('boom');
    await expect(second).resolves.toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(order).toEqual(['first', 'second']);
    expect(mutex.size()).toBe(0);
  });
});

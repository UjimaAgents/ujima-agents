import { describe, expect, it } from 'vitest';
import {
  isOpenAIResponsesTerminalEvent,
  openAIResponsesErrorMessage,
  shouldUseOpenAIResponsesSocket,
  stripOpenAIResponsesTransportFields,
} from './openai-responses.js';

describe('shouldUseOpenAIResponsesSocket', () => {
  it('recognizes streaming responses requests and preserves request body fields', () => {
    const body = JSON.stringify({
      model: 'gpt-5.4-mini',
      stream: true,
      max_output_tokens: 321,
      reasoning: { effort: 'high' },
    });

    const target = shouldUseOpenAIResponsesSocket(
      'https://codex.test/backend-api/codex/responses',
      { method: 'POST', body },
    );

    expect(target?.url.toString()).toBe('https://codex.test/backend-api/codex/responses');
    expect(target?.body.max_output_tokens).toBe(321);
    expect(target?.body.reasoning).toEqual({ effort: 'high' });
  });

  it('rejects non-streaming requests', () => {
    const target = shouldUseOpenAIResponsesSocket(
      'https://codex.test/backend-api/codex/responses',
      { method: 'POST', body: JSON.stringify({ stream: false }) },
    );

    expect(target).toBeNull();
  });
});

describe('stripOpenAIResponsesTransportFields', () => {
  it('drops transport-only fields and keeps payload fields', () => {
    expect(stripOpenAIResponsesTransportFields({
      stream: true,
      background: true,
      model: 'gpt-5.4-mini',
      max_output_tokens: 200,
    })).toEqual({
      model: 'gpt-5.4-mini',
      max_output_tokens: 200,
    });
  });
});

describe('responses events', () => {
  it.each([
    [{ type: 'response.failed', error: { code: 'context_length_exceeded', message: 'too long' } }, 'context_length_exceeded: too long'],
    [{ type: 'response.failed', response: { error: { code: 'server_error', message: 'try later' } } }, 'server_error: try later'],
    [{ type: 'error', message: 'plain' }, 'plain'],
    [{ detail: 'Unauthorized' }, 'Unauthorized'],
    [{ error: 'bad token' }, 'bad token'],
    [{ detail: [{ loc: ['body'] }] }, undefined],
    [null, undefined],
  ])('reads the message out of %j', (value, message) => {
    expect(openAIResponsesErrorMessage(value)).toBe(message);
  });

  it('recognizes the last event of a response', () => {
    expect(isOpenAIResponsesTerminalEvent({ type: 'response.completed' })).toBe(true);
    expect(isOpenAIResponsesTerminalEvent({ type: 'response.done' })).toBe(true);
    expect(isOpenAIResponsesTerminalEvent({ type: 'response.failed' })).toBe(true);
    expect(isOpenAIResponsesTerminalEvent({ type: 'response.created' })).toBe(false);
  });
});

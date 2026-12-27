import { describe, expect, it, vi } from 'vitest';
import type { AiService } from '../ai-service.js';
import type { Decisions } from './decisions.js';
import { MemoryReviewService } from './memory-review.js';
import type { ApiRepository } from './repository-reader.js';

describe('MemoryReviewService', () => {
  it('counts memory writes under the underscore names the model calls', async () => {
    const saveSelfImprovementReview = vi.fn();
    const service = new MemoryReviewService(
      {} as never,
      { getMember: () => ({ id: 'agent-1' }), saveSelfImprovementReview } as unknown as ApiRepository,
      {} as never,
      {
        generateMemoryReview: async () => ({
          text: '',
          steps: [
            {
              toolCalls: [
                { toolName: 'memory_write', input: { key: 'a', value: 'b' } },
                { toolName: 'procedure', input: { operation: 'add' } },
                { toolName: 'procedure', input: { operation: 'list' } },
              ],
            },
          ],
        }),
      } as unknown as AiService,
    );

    await service.runManual({ organizationId: 'org-1', memberId: 'agent-1', channelId: 'general' });

    expect(saveSelfImprovementReview).toHaveBeenCalledWith(
      expect.objectContaining({ memoryWrites: 1, procedureWrites: 1 }),
    );
  });

  it.each([
    ['skips the review after a turn when there is clearly nothing to save', true, 0],
    ['reviews when there may be something, or when no model decided', false, 1],
  ])('%s', async (_case, clearlyNo, reviews) => {
    const generateMemoryReview = vi.fn(async () => ({ text: '', steps: [] }));
    const isClearlyNo = vi.fn(async () => clearlyNo);
    const service = new MemoryReviewService(
      {} as never,
      {
        getMember: () => ({ id: 'agent-1', name: 'Ana' }),
        listMessages: () => ({ data: [{ senderId: 'agent-1', senderKind: 'agent', kind: 'agent', content: 'Thanks!' }] }),
        saveSelfImprovementReview: vi.fn(),
      } as unknown as ApiRepository,
      {} as never,
      { generateMemoryReview } as unknown as AiService,
      { nudgeInterval: 1, decisions: { isClearlyNo } as unknown as Decisions },
    );
    const turn = { organizationId: 'org-1', memberId: 'agent-1', channelId: 'general', runId: 'run-1' };

    service.noteTurn(turn);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isClearlyNo).toHaveBeenCalledTimes(1);
    expect(generateMemoryReview).toHaveBeenCalledTimes(reviews);

    // A review that a person asked for always runs.
    await service.runManual(turn);
    expect(isClearlyNo).toHaveBeenCalledTimes(1);
    expect(generateMemoryReview).toHaveBeenCalledTimes(reviews + 1);
  });
});

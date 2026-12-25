import { describe, expect, it, vi } from 'vitest';
import type { AiService } from '../ai-service.js';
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
});

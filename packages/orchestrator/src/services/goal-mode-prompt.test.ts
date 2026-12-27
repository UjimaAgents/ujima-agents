import { describe, expect, it } from 'vitest';
import { GoalSchema, GoalTaskSchema } from '@ujima/shared';
import { pendingGoalTasksPrompt } from './goal-mode-prompt.js';

const stamps = { createdAt: '2026-05-04T00:00:00.000Z', updatedAt: '2026-05-04T00:00:00.000Z' };
const goal = (id: string, supervisorId: string) =>
  GoalSchema.parse({
    id, organizationId: 'org-1', channelId: 'general', title: `Goal ${id}`, status: 'running', supervisorId, ...stamps,
  });
const task = (id: string, goalId: string, assigneeId: string, status = 'pending') =>
  GoalTaskSchema.parse({
    id, organizationId: 'org-1', goalId, title: `Task ${id}`, status, assigneeId, createdBy: 'owner', ...stamps,
  });

describe('pendingGoalTasksPrompt', () => {
  const goals = [goal('g1', 'ada'), goal('g2', 'cleo')];
  const tasks = [
    task('supervised', 'g1', 'bob'),
    task('own', 'g2', 'ada'),
    task('someone-elses', 'g2', 'bob'),
    task('finished', 'g2', 'ada', 'completed'),
  ];
  const listed = (agentId: string) =>
    [...(pendingGoalTasksPrompt(agentId, tasks, goals) ?? '').matchAll(/task_id=([\w-]+)/g)].map((match) => match[1]);

  it('lists only the tasks the agent owns or supervises', () => {
    expect(listed('ada')).toEqual(['supervised', 'own']);
    expect(listed('bob')).toEqual(['supervised', 'someone-elses']);
    expect(pendingGoalTasksPrompt('dee', tasks, goals)).toBeUndefined();
  });
});

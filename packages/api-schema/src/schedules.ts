import { z } from 'zod';
import {
  CreateScheduledJobInputSchema,
  IdSchema,
  ScheduledJobSchema,
  UpdateScheduledJobInputSchema,
} from '@ujima/shared';

export const CreateScheduledJobRequestSchema = CreateScheduledJobInputSchema;
export type CreateScheduledJobRequest = z.infer<typeof CreateScheduledJobRequestSchema>;

export const CreateScheduledJobResponseSchema = z.object({
  job: ScheduledJobSchema,
});
export type CreateScheduledJobResponse = z.infer<typeof CreateScheduledJobResponseSchema>;

export const UpdateScheduledJobRequestSchema = UpdateScheduledJobInputSchema;
export type UpdateScheduledJobRequest = z.infer<typeof UpdateScheduledJobRequestSchema>;

// Only heartbeats take a member: a schedule posts as its owner, so nobody may hand one to someone else.
export const CreateHeartbeatRequestSchema = CreateScheduledJobInputSchema.extend({ memberId: IdSchema.optional() });
export const UpdateHeartbeatRequestSchema = UpdateScheduledJobInputSchema.extend({ memberId: IdSchema.optional() });

export const UpdateScheduledJobResponseSchema = z.object({
  job: ScheduledJobSchema,
});
export type UpdateScheduledJobResponse = z.infer<typeof UpdateScheduledJobResponseSchema>;

export const ListScheduledJobsResponseSchema = z.object({
  jobs: z.array(ScheduledJobSchema),
});
export type ListScheduledJobsResponse = z.infer<typeof ListScheduledJobsResponseSchema>;

export const GetScheduledJobResponseSchema = z.object({
  job: ScheduledJobSchema,
});
export type GetScheduledJobResponse = z.infer<typeof GetScheduledJobResponseSchema>;

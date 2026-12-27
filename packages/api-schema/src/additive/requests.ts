import { OrganizationSchema } from '@ujima/shared';
import { z } from 'zod';

export const ListOrganizationsResponseSchema = z.object({
  organizations: z.array(OrganizationSchema),
});
export type ListOrganizationsResponse = z.infer<typeof ListOrganizationsResponseSchema>;

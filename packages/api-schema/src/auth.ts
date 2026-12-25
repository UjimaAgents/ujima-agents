import { AuthSessionSchema, AuthUserSchema, IdSchema, MemberSchema } from '@ujima/shared';
import { z } from 'zod';

export const SessionAuthStateSchema = z.object({
  authenticated: z.boolean(),
  user: AuthUserSchema.nullable(),
  member: MemberSchema.nullable(),
  session: AuthSessionSchema.nullable(),
});
export type SessionAuthState = z.infer<typeof SessionAuthStateSchema>;

export const AuthLoginRequestSchema = z.object({
  organizationId: IdSchema.optional(),
  email: z.string().email(),
  password: z.string().min(8),
});
export type AuthLoginRequest = z.infer<typeof AuthLoginRequestSchema>;

export const AuthSessionResponseSchema = z.object({
  auth: SessionAuthStateSchema.extend({
    authenticated: z.literal(true),
    user: AuthUserSchema,
    member: MemberSchema,
    session: AuthSessionSchema,
  }),
  sessionToken: z.string().min(1),
});
export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;

export const AuthLogoutResponseSchema = z.object({
  loggedOut: z.boolean(),
});
export type AuthLogoutResponse = z.infer<typeof AuthLogoutResponseSchema>;

export const AccessibleOrganizationsResponseSchema = z.object({
  organizations: z.array(z.object({
    id: IdSchema,
    name: z.string(),
  })),
});
export type AccessibleOrganizationsResponse = z.infer<typeof AccessibleOrganizationsResponseSchema>;

export const AuthSwitchOrganizationRequestSchema = z.object({
  organizationId: IdSchema,
});
export type AuthSwitchOrganizationRequest = z.infer<typeof AuthSwitchOrganizationRequestSchema>;

/**
 * `POST /api/auth/reset-owner-password` — operator recovery. Authorized by
 * the daemon bearer token only (used by `ujima reset-password`); the web
 * proxy does not expose it.
 */
export const ResetOwnerPasswordRequestSchema = z.object({
  email: z.string().trim().min(1),
  newPassword: z.string(),
});
export type ResetOwnerPasswordRequest = z.infer<typeof ResetOwnerPasswordRequestSchema>;

export const ResetOwnerPasswordResponseSchema = z.object({
  ok: z.literal(true),
});
export type ResetOwnerPasswordResponse = z.infer<typeof ResetOwnerPasswordResponseSchema>;

/**
 * Error body for reset-owner-password: the standard `{code, message}` plus
 * an `error` alias carrying the same human message for the CLI.
 */
export const ResetOwnerPasswordErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  error: z.string().optional(),
});
export type ResetOwnerPasswordError = z.infer<typeof ResetOwnerPasswordErrorSchema>;

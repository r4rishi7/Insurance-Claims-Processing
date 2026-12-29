import type { Role } from "@/app/types";

export const ADMIN_CREATABLE_ROLES: readonly Role[];
export const ALLOWED_ROLE_CHANGE_TARGETS: readonly Role[];

export interface RoleChangeValidationInput {
  actingUserId: string;
  targetUserId: string;
  currentRole: Role;
  targetRole: unknown;
  confirmRoleChange: unknown;
  isActive: boolean;
  hasRoleBoundHistory: boolean;
}

export interface RoleChangeValidationResult {
  ok: boolean;
  status: number;
  error: string | null;
}

export function validateAdminRoleChange(
  input: RoleChangeValidationInput
): RoleChangeValidationResult;

export function generateTemporaryPassword(email?: string): string;

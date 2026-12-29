import { randomBytes } from "node:crypto";
import { validateNewPassword } from "./password_core.mjs";

export const ADMIN_CREATABLE_ROLES = ["CLAIMS_ADJUSTER"];
export const ALLOWED_ROLE_CHANGE_TARGETS = ["CLAIMS_ADJUSTER", "POLICYHOLDER"];

/**
 * Validates whether an ADMIN can change `targetUser` to `targetRole`.
 * Prevents self-role changes, unauthorized escalation to ADMIN, and no-op updates.
 */
export function validateAdminRoleChange({
  actingUserId,
  targetUserId,
  currentRole,
  targetRole,
  confirmRoleChange,
  isActive,
  hasRoleBoundHistory,
}) {
  if (typeof targetRole !== "string" || !ALLOWED_ROLE_CHANGE_TARGETS.includes(targetRole)) {
    return {
      ok: false,
      status: 403,
      error: "Only POLICYHOLDER and CLAIMS_ADJUSTER role assignments are permitted here.",
    };
  }
  if (actingUserId === targetUserId) {
    return {
      ok: false,
      status: 409,
      error: "You cannot change your own role.",
    };
  }
  if (confirmRoleChange !== true) {
    return {
      ok: false,
      status: 400,
      error: "Explicit confirmation (confirmRoleChange: true) is required to change a user's role.",
    };
  }
  if (currentRole === targetRole) {
    return {
      ok: false,
      status: 409,
      error: `The user already holds the ${targetRole} role.`,
    };
  }
  if (!isActive) {
    return {
      ok: false,
      status: 409,
      error: "Activate the user account before changing their role.",
    };
  }
  if (hasRoleBoundHistory) {
    return {
      ok: false,
      status: 409,
      error:
        "This user's role cannot be changed because they already have policies, reviews, or reference cases.",
    };
  }
  return { ok: true, status: 200, error: null };
}

/**
 * Generates a cryptographically random temporary password that satisfies
 * ClaimGuard's complexity policy for first-login password setup.
 */
export function generateTemporaryPassword(email) {
  for (let i = 0; i < 5; i += 1) {
    const token = randomBytes(12).toString("base64url");
    const candidate = `Cg!${token}9A`;
    if (validateNewPassword(candidate, candidate, email).valid) {
      return candidate;
    }
  }
  throw new Error("Could not generate a compliant temporary password.");
}

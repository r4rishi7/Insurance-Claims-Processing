import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  ADMIN_CREATABLE_ROLES,
  ALLOWED_ROLE_CHANGE_TARGETS,
  generateTemporaryPassword,
  validateAdminRoleChange,
} from "../app/lib/userRoleManagement.mjs";
import { validateNewPassword } from "../app/lib/password_core.mjs";

const backendDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")),
  ".."
);
const repoDir = path.resolve(backendDir, "..");

test("validateAdminRoleChange allows eligible POLICYHOLDER -> CLAIMS_ADJUSTER promotion and blocks escalation/invalid states", () => {
  assert.deepEqual(ADMIN_CREATABLE_ROLES, ["CLAIMS_ADJUSTER"]);
  assert.deepEqual(ALLOWED_ROLE_CHANGE_TARGETS, ["CLAIMS_ADJUSTER", "POLICYHOLDER"]);

  const okPromote = validateAdminRoleChange({
    actingUserId: "admin-1",
    targetUserId: "user-1",
    currentRole: "POLICYHOLDER",
    targetRole: "CLAIMS_ADJUSTER",
    confirmRoleChange: true,
    isActive: true,
    hasRoleBoundHistory: false,
  });
  assert.equal(okPromote.ok, true);
  assert.equal(okPromote.status, 200);

  const okDemote = validateAdminRoleChange({
    actingUserId: "admin-1",
    targetUserId: "user-2",
    currentRole: "CLAIMS_ADJUSTER",
    targetRole: "POLICYHOLDER",
    confirmRoleChange: true,
    isActive: true,
    hasRoleBoundHistory: false,
  });
  assert.equal(okDemote.ok, true);

  const escalateAdmin = validateAdminRoleChange({
    actingUserId: "admin-1",
    targetUserId: "user-1",
    currentRole: "CLAIMS_ADJUSTER",
    targetRole: "ADMIN",
    confirmRoleChange: true,
    isActive: true,
    hasRoleBoundHistory: false,
  });
  assert.equal(escalateAdmin.ok, false);
  assert.equal(escalateAdmin.status, 403);

  const selfChange = validateAdminRoleChange({
    actingUserId: "admin-1",
    targetUserId: "admin-1",
    currentRole: "ADMIN",
    targetRole: "CLAIMS_ADJUSTER",
    confirmRoleChange: true,
    isActive: true,
    hasRoleBoundHistory: false,
  });
  assert.equal(selfChange.ok, false);
  assert.equal(selfChange.status, 409);

  const unconfirmed = validateAdminRoleChange({
    actingUserId: "admin-1",
    targetUserId: "user-1",
    currentRole: "POLICYHOLDER",
    targetRole: "CLAIMS_ADJUSTER",
    confirmRoleChange: false,
    isActive: true,
    hasRoleBoundHistory: false,
  });
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.status, 400);

  const inactive = validateAdminRoleChange({
    actingUserId: "admin-1",
    targetUserId: "user-1",
    currentRole: "POLICYHOLDER",
    targetRole: "CLAIMS_ADJUSTER",
    confirmRoleChange: true,
    isActive: false,
    hasRoleBoundHistory: false,
  });
  assert.equal(inactive.ok, false);
  assert.equal(inactive.status, 409);

  const withHistory = validateAdminRoleChange({
    actingUserId: "admin-1",
    targetUserId: "user-1",
    currentRole: "POLICYHOLDER",
    targetRole: "CLAIMS_ADJUSTER",
    confirmRoleChange: true,
    isActive: true,
    hasRoleBoundHistory: true,
  });
  assert.equal(withHistory.ok, false);
  assert.equal(withHistory.status, 409);
});

test("generateTemporaryPassword produces unique passwords compliant with ClaimGuard password policy", () => {
  const email = "adjuster.new@claimguard.internal";
  const pw1 = generateTemporaryPassword(email);
  const pw2 = generateTemporaryPassword(email);
  assert.notEqual(pw1, pw2);
  assert.equal(validateNewPassword(pw1, pw1, email).valid, true);
  assert.equal(validateNewPassword(pw2, pw2, email).valid, true);
});

test("migration 009 enforces last-admin demotion guard, session revocation, and audit_log triggers", () => {
  const m9 = fs.readFileSync(
    path.join(repoDir, "database/migrations/009_admin_role_management.sql"),
    "utf8"
  );
  assert.match(m9, /CREATE TRIGGER trg_user_admin_demotion_guard/i);
  assert.match(m9, /the last active administrator cannot be demoted/i);
  assert.match(m9, /CREATE TRIGGER trg_user_role_change_revoke_sessions/i);
  assert.match(m9, /UPDATE user_session\s+SET\s+revoked_at = now\(\)/i);
  assert.match(m9, /CREATE TRIGGER trg_user_created_audit/i);
  assert.match(m9, /'USER_CREATED'/);
  assert.match(m9, /CREATE TRIGGER trg_user_role_change_audit/i);
  assert.match(m9, /'USER_ROLE_CHANGED'/);
  assert.match(m9, /'previous_role'/);
  assert.match(m9, /'new_role'/);
  assert.match(m9, /current_setting\('claimguard\.actor_id', true\)/);
});

test("admin user API routes enforce ADMIN RBAC, actor attribution, and preserve public registration isolation", () => {
  const createRoute = fs.readFileSync(
    path.join(backendDir, "app/api/admin/users/route.ts"),
    "utf8"
  );
  assert.match(createRoute, /requireRole\("ADMIN"\)/);
  assert.match(createRoute, /ADMIN_CREATABLE_ROLES/);
  assert.match(createRoute, /bcrypt\.hash\(temporaryPassword, BCRYPT_COST\)/);
  assert.match(createRoute, /set_config\('claimguard\.actor_id'/);
  assert.match(createRoute, /is_active, must_change_password, email_verified, email_verified_at/);

  const patchRoute = fs.readFileSync(
    path.join(backendDir, "app/api/admin/users/[id]/route.ts"),
    "utf8"
  );
  assert.match(patchRoute, /requireRole\("ADMIN"\)/);
  assert.match(patchRoute, /validateAdminRoleChange/);
  assert.match(patchRoute, /set_config\('claimguard\.actor_id'/);
  assert.match(patchRoute, /FOR UPDATE OF u/);
  assert.match(patchRoute, /sessionsRevoked: hasRoleName/);

  const registerRoute = fs.readFileSync(
    path.join(backendDir, "app/api/auth/register/route.ts"),
    "utf8"
  );
  assert.match(registerRoute, /WHERE role_name = 'POLICYHOLDER'/);
  assert.match(registerRoute, /hasForbiddenRegistrationFields/);
});

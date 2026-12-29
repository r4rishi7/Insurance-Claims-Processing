import { NextResponse } from "next/server";
import pool from "@/app/db/pool";
import { requireRole } from "@/app/lib/auth";
import { dbErrorResponse, isUuid, jsonError, readJsonObject } from "@/app/lib/http";
import { validateAdminRoleChange } from "@/app/lib/userRoleManagement.mjs";
import type { Role } from "@/app/types";

/**
 * PATCH /api/admin/users/[id]   (ADMIN)
 * body: { isActive?: boolean, roleName?: Role, confirmRoleChange?: boolean }
 * - Deactivation fires trg_user_deactivate_revoke_sessions (migration 001),
 *   trg_user_status_guard (migration 004), and trg_user_status_audit.
 * - Role updates fire trg_user_admin_demotion_guard, trg_user_role_change_guard,
 *   trg_user_role_change_revoke_sessions, and trg_user_role_change_audit.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const auth = await requireRole("ADMIN");
  if ("response" in auth) return auth.response;
  const { id } = await params;
  if (!isUuid(id)) return jsonError(404, "User not found.");

  const body = await readJsonObject(request);
  if (!body) return jsonError(400, "Invalid request.");

  const hasIsActive = body.isActive !== undefined;
  const hasRoleName = body.roleName !== undefined;
  if (!hasIsActive && !hasRoleName) {
    return jsonError(400, "Specify isActive or roleName to update.");
  }
  if (hasIsActive && typeof body.isActive !== "boolean") {
    return jsonError(400, "isActive must be true or false.");
  }
  if (hasIsActive && id === auth.user.userId && body.isActive === false) {
    return jsonError(409, "You cannot deactivate your own account.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('claimguard.actor_id', $1, true)", [auth.user.userId]);

    const currentRes = await client.query<{
      user_id: string;
      is_active: boolean;
      role_name: Role;
      has_role_bound_history: boolean;
    }>(
      `SELECT u.user_id,
              u.is_active,
              r.role_name,
              (
                EXISTS (SELECT 1 FROM policy p WHERE p.holder_id = u.user_id)
                OR EXISTS (SELECT 1 FROM review rv WHERE rv.reviewer_id = u.user_id)
                OR EXISTS (SELECT 1 FROM reference_fraud_case rc
                           WHERE rc.created_by = u.user_id OR rc.deactivated_by = u.user_id)
              ) AS has_role_bound_history
       FROM app_user u
       JOIN app_role r ON r.role_id = u.role_id
       WHERE u.user_id = $1
       FOR UPDATE OF u`,
      [id]
    );
    if (currentRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return jsonError(404, "User not found.");
    }

    const current = currentRes.rows[0];
    let nextIsActive = current.is_active;
    let nextRoleName = current.role_name;

    if (hasIsActive) {
      const targetActive = body.isActive as boolean;
      if (targetActive === current.is_active && !hasRoleName) {
        await client.query("ROLLBACK");
        return jsonError(409, `The user is already ${targetActive ? "active" : "inactive"}.`);
      }
      if (targetActive !== current.is_active) {
        await client.query(`UPDATE app_user SET is_active = $2 WHERE user_id = $1`, [
          id,
          targetActive,
        ]);
        nextIsActive = targetActive;
      }
    }

    if (hasRoleName) {
      const check = validateAdminRoleChange({
        actingUserId: auth.user.userId,
        targetUserId: id,
        currentRole: current.role_name,
        targetRole: body.roleName,
        confirmRoleChange: body.confirmRoleChange,
        isActive: nextIsActive,
        hasRoleBoundHistory: current.has_role_bound_history,
      });
      if (!check.ok) {
        await client.query("ROLLBACK");
        return jsonError(check.status, check.error ?? "Role change rejected.");
      }

      const targetRole = body.roleName as Role;
      await client.query(
        `UPDATE app_user
         SET role_id = (SELECT role_id FROM app_role WHERE role_name = $2)
         WHERE user_id = $1`,
        [id, targetRole]
      );
      nextRoleName = targetRole;
    }

    await client.query("COMMIT");
    return NextResponse.json({
      userId: id,
      isActive: nextIsActive,
      roleName: nextRoleName,
      sessionsRevoked: hasRoleName,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return dbErrorResponse(err, "PATCH /api/admin/users/[id]");
  } finally {
    client.release();
  }
}

import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import pool from "@/app/db/pool";
import { requireRole } from "@/app/lib/auth";
import { cleanText, dbErrorResponse, jsonError, readJsonObject } from "@/app/lib/http";
import { BCRYPT_COST } from "@/app/lib/password_core.mjs";
import { ADMIN_CREATABLE_ROLES, generateTemporaryPassword } from "@/app/lib/userRoleManagement.mjs";
import { isValidEmail } from "@/app/lib/verification";
import type { Role } from "@/app/types";

/**
 * POST /api/admin/users   (ADMIN)
 * Provisions a new CLAIMS_ADJUSTER account with a cryptographically random
 * temporary password and must_change_password = true.
 * trg_user_created_audit records USER_CREATED with claimguard.actor_id.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const auth = await requireRole("ADMIN");
  if ("response" in auth) return auth.response;

  const body = await readJsonObject(request);
  if (!body) return jsonError(400, "Invalid request.");

  const requestedRole = body.roleName === undefined ? "CLAIMS_ADJUSTER" : body.roleName;
  if (
    typeof requestedRole !== "string" ||
    !(ADMIN_CREATABLE_ROLES as readonly string[]).includes(requestedRole)
  ) {
    return jsonError(403, "Only CLAIMS_ADJUSTER accounts can be created from the admin console.");
  }

  const fullName = cleanText(body.fullName, 2, 120);
  if (!fullName) {
    return jsonError(400, "Enter a full name between 2 and 120 characters.");
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!isValidEmail(email)) {
    return jsonError(400, "Enter a valid email address.");
  }

  const temporaryPassword = generateTemporaryPassword(email);
  const passwordHash = await bcrypt.hash(temporaryPassword, BCRYPT_COST);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('claimguard.actor_id', $1, true)", [auth.user.userId]);

    const { rows } = await client.query<{
      user_id: string;
      email: string;
      full_name: string;
      is_active: boolean;
      must_change_password: boolean;
    }>(
      `INSERT INTO app_user (
         role_id, email, password_hash, full_name,
         is_active, must_change_password, email_verified, email_verified_at
       )
       SELECT role_id, $1, $2, $3, true, true, true, now()
       FROM app_role
       WHERE role_name = $4
       RETURNING user_id, email, full_name, is_active, must_change_password`,
      [email, passwordHash, fullName, requestedRole]
    );

    if (rows.length === 0) {
      await client.query("ROLLBACK");
      return jsonError(500, "Role configuration is missing.");
    }

    await client.query("COMMIT");
    const created = rows[0];
    return NextResponse.json(
      {
        userId: created.user_id,
        email: created.email,
        fullName: created.full_name,
        roleName: requestedRole as Role,
        isActive: created.is_active,
        mustChangePassword: created.must_change_password,
        temporaryPassword,
      },
      { status: 201 }
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    return dbErrorResponse(err, "POST /api/admin/users");
  } finally {
    client.release();
  }
}

import pool from "@/app/db/pool";
import { requirePageUser } from "@/app/lib/auth";
import SimpleShell from "@/app/components/SimpleShell";
import { ROLE_LABELS, type Role } from "@/app/types";
import CreateAdjusterForm from "./CreateAdjusterForm";
import UserRoleAction from "./UserRoleAction";
import UserStatusButton from "./UserStatusButton";

export const metadata = { title: "Users & sessions | ClaimGuard" };

// Admin only: every user, their role, live sessions, role management, and activation.
export default async function AdminUsersPage() {
  const user = await requirePageUser("ADMIN");

  const { rows } = await pool.query<{
    user_id: string;
    full_name: string;
    email: string;
    role_name: Role;
    is_active: boolean;
    must_change_password: boolean;
    live_sessions: number;
    has_role_bound_history: boolean;
  }>(
    `SELECT u.user_id, u.full_name, u.email, r.role_name, u.is_active,
            u.must_change_password,
            (SELECT count(*)::int FROM v_active_session s
             WHERE s.user_id = u.user_id) AS live_sessions,
            (
              EXISTS (SELECT 1 FROM policy p WHERE p.holder_id = u.user_id)
              OR EXISTS (SELECT 1 FROM review rv WHERE rv.reviewer_id = u.user_id)
              OR EXISTS (SELECT 1 FROM reference_fraud_case rc
                         WHERE rc.created_by = u.user_id OR rc.deactivated_by = u.user_id)
            ) AS has_role_bound_history
     FROM app_user u
     JOIN app_role r ON r.role_id = u.role_id
     ORDER BY r.role_id DESC, u.full_name`
  );

  return (
    <SimpleShell
      user={user}
      title="Users & sessions"
      subtitle="Appoint claims adjusters, promote eligible policyholders, or deactivate accounts. Role and status changes revoke active sessions and are recorded in the audit log."
    >
      <CreateAdjusterForm />

      <div className="panel overflow-x-auto">
        <table className="w-full min-w-[880px] text-left text-sm">
          <thead className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-5 py-3">Name</th>
              <th className="px-5 py-3">Email</th>
              <th className="px-5 py-3">Role</th>
              <th className="px-5 py-3">Status</th>
              <th className="px-5 py-3 text-right">Live sessions</th>
              <th className="px-5 py-3 text-right">Role management</th>
              <th className="px-5 py-3 text-right">Account</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.user_id} className="border-b border-slate-50 last:border-0">
                <td className="px-5 py-3 font-medium text-[#172b4d]">
                  {r.full_name}
                  {r.must_change_password && (
                    <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                      Password reset pending
                    </span>
                  )}
                </td>
                <td className="px-5 py-3 text-slate-600">{r.email}</td>
                <td className="px-5 py-3">{ROLE_LABELS[r.role_name]}</td>
                <td className="px-5 py-3">
                  {r.is_active ? (
                    <span className="text-emerald-700">Active</span>
                  ) : (
                    <span className="text-slate-400">Deactivated</span>
                  )}
                </td>
                <td className="px-5 py-3 text-right">{r.live_sessions}</td>
                <td className="px-5 py-3 text-right">
                  <UserRoleAction
                    userId={r.user_id}
                    name={r.full_name}
                    roleName={r.role_name}
                    isActive={r.is_active}
                    isSelf={r.user_id === user.userId}
                    hasRoleBoundHistory={r.has_role_bound_history}
                  />
                </td>
                <td className="px-5 py-3 text-right">
                  {r.user_id === user.userId ? (
                    <span className="text-xs text-slate-400">You</span>
                  ) : (
                    <UserStatusButton userId={r.user_id} name={r.full_name} isActive={r.is_active} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </SimpleShell>
  );
}

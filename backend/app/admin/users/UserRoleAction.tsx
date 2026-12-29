"use client";

import { useState } from "react";
import type { Role } from "@/app/types";

interface Props {
  userId: string;
  name: string;
  roleName: Role;
  isActive: boolean;
  isSelf: boolean;
  hasRoleBoundHistory: boolean;
}

export default function UserRoleAction({
  userId,
  name,
  roleName,
  isActive,
  isSelf,
  hasRoleBoundHistory,
}: Props) {
  const [confirming, setConfirming] = useState<Role | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (isSelf) {
    return <span className="text-xs text-slate-400">You</span>;
  }
  if (roleName === "ADMIN") {
    return <span className="text-xs text-slate-400">Protected</span>;
  }
  if (hasRoleBoundHistory) {
    return (
      <span
        className="text-xs text-slate-400"
        title="Role cannot change because this user has policies, reviews, or reference cases."
      >
        Locked (has history)
      </span>
    );
  }
  if (!isActive) {
    return <span className="text-xs text-slate-400">Inactive</span>;
  }

  const targetRole: Role =
    roleName === "POLICYHOLDER" ? "CLAIMS_ADJUSTER" : "POLICYHOLDER";
  const actionLabel =
    roleName === "POLICYHOLDER" ? "Promote to Adjuster" : "Demote to Policyholder";

  async function applyRoleChange() {
    if (!confirming) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          roleName: confirming,
          confirmRoleChange: true,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update user role.");
      setBusy(false);
    }
  }

  if (confirming) {
    return (
      <div className="inline-flex flex-col items-end gap-1.5 text-right">
        <p className="max-w-[240px] text-xs text-slate-700">
          Change <span className="font-semibold">{name}</span> to{" "}
          <span className="font-semibold">{confirming}</span>? Active sessions will be revoked.
        </p>
        <div className="flex gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirming(null)}
            className="rounded border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void applyRoleChange()}
            className="rounded bg-[#315ee7] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#2446a5] disabled:opacity-50"
          >
            {busy ? "Saving…" : "Confirm"}
          </button>
        </div>
        {error && <p className="max-w-[240px] text-xs text-red-700">{error}</p>}
      </div>
    );
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          setError(null);
          setConfirming(targetRole);
        }}
        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-[#172b4d] hover:bg-slate-50"
      >
        {actionLabel}
      </button>
      {error && <p className="mt-1 max-w-[220px] text-left text-xs text-red-700">{error}</p>}
    </div>
  );
}

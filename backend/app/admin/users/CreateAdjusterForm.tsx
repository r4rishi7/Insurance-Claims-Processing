"use client";

import { useState } from "react";
import { Check, Copy, UserPlus } from "lucide-react";

interface CreatedAdjuster {
  userId: string;
  fullName: string;
  email: string;
  roleName: string;
  temporaryPassword: string;
}

export default function CreateAdjusterForm() {
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedAdjuster | null>(null);
  const [copied, setCopied] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setCreated(null);
    setCopied(false);

    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fullName,
          email,
          roleName: "CLAIMS_ADJUSTER",
        }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<CreatedAdjuster> & {
        error?: string;
      };
      if (!res.ok || !body.temporaryPassword || !body.email) {
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      setCreated(body as CreatedAdjuster);
      setFullName("");
      setEmail("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the claims adjuster.");
    } finally {
      setBusy(false);
    }
  }

  async function copyPassword() {
    if (!created) return;
    await navigator.clipboard.writeText(created.temporaryPassword);
    setCopied(true);
  }

  const input =
    "mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-[#315ee7] focus:ring-2 focus:ring-[#315ee7]/20";

  return (
    <div className="panel mb-6 p-5">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#eef3fe] text-[#315ee7]">
          <UserPlus className="h-4 w-4" />
        </span>
        <div>
          <h2 className="text-sm font-semibold text-[#172b4d]">Appoint Claims Adjuster</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Creates a verified <span className="font-medium text-slate-700">CLAIMS_ADJUSTER</span>{" "}
            account with a one-time temporary password. Password rotation is enforced on first sign-in.
          </p>
        </div>
      </div>

      <form onSubmit={onSubmit} className="mt-4 grid gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">Full name</span>
          <input
            type="text"
            required
            minLength={2}
            maxLength={120}
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="e.g. Meera Krishnan"
            className={input}
          />
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">Work email</span>
          <input
            type="email"
            required
            maxLength={254}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="meera.krishnan@claimguard.internal"
            className={input}
          />
        </label>
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-[#315ee7] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2446a5] disabled:opacity-50"
        >
          {busy ? "Creating…" : "Create adjuster"}
        </button>
      </form>

      {error && (
        <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      {created && (
        <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
          <p className="font-semibold">
            Claims Adjuster account created for {created.fullName} ({created.email})
          </p>
          <p className="mt-1 text-xs text-emerald-800">
            Share this temporary password securely out-of-band. It is shown only once and must be
            changed on first login.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="rounded border border-emerald-300 bg-white px-2.5 py-1 font-mono text-xs text-slate-900">
              {created.temporaryPassword}
            </code>
            <button
              type="button"
              onClick={() => void copyPassword()}
              className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-2.5 py-1 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="ml-auto rounded border border-emerald-300 bg-white px-2.5 py-1 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
            >
              Refresh table
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

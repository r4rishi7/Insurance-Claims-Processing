import { redirect } from "next/navigation";
import { getSessionUser, homePathFor } from "@/app/lib/auth";
import ClaimGuardLogo from "@/app/components/ClaimGuardLogo";
import LoginForm from "./LoginForm";
import FirstLoginPasswordDialog from "./FirstLoginPasswordDialog";

export const metadata = { title: "Sign in | ClaimGuard" };

export default async function LoginPage() {
  const user = await getSessionUser();
  if (user && !user.mustChangePassword) redirect(homePathFor(user.role));

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f4f6fa] px-4">
      {user?.mustChangePassword && (
        <FirstLoginPasswordDialog fullName={user.fullName} email={user.email} />
      )}
      <div className="w-full max-w-sm">
        <div className="mb-6">
          <ClaimGuardLogo size="md" variant="light" subtitle="Claims intelligence" />
        </div>
        <div className="panel p-6">
          <h1 className="text-lg font-bold text-[#172b4d]">Sign in</h1>
          <p className="mt-1 mb-5 text-sm text-slate-500">
            Policyholders, claims adjusters and administrators sign in here.
          </p>
          <LoginForm />
          <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-4 text-xs text-slate-500">
            <a href="/register" className="font-semibold text-[#315ee7] hover:underline">
              Create account
            </a>
            <a href="/verify-email" className="hover:text-slate-800 hover:underline">
              Verify email
            </a>
          </div>
        </div>
      </div>
    </main>
  );
}

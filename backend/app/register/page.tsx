import { redirect } from "next/navigation";
import { getSessionUser, homePathFor } from "@/app/lib/auth";
import ClaimGuardLogo from "@/app/components/ClaimGuardLogo";
import RegisterForm from "./RegisterForm";

export const metadata = { title: "Create account | ClaimGuard" };

export default async function RegisterPage() {
  const user = await getSessionUser();
  if (user && !user.mustChangePassword) redirect(homePathFor(user.role));
  if (user?.mustChangePassword) redirect("/login");

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f4f6fa] px-4 py-8">
      <div className="w-full max-w-md">
        <div className="mb-6">
          <ClaimGuardLogo size="md" variant="light" subtitle="Policyholder registration" />
        </div>
        <div className="panel p-6">
          <h1 className="text-lg font-bold text-[#172b4d]">Create account</h1>
          <p className="mt-1 mb-5 text-sm text-slate-500">
            Register as a policyholder to submit and track insurance claims.
          </p>
          <RegisterForm />
          <p className="mt-5 border-t border-slate-100 pt-4 text-center text-xs text-slate-500">
            Already have an account?{" "}
            <a href="/login" className="font-semibold text-[#315ee7] hover:underline">
              Sign in
            </a>
          </p>
        </div>
      </div>
    </main>
  );
}

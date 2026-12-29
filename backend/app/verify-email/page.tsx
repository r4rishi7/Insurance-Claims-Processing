import ClaimGuardLogo from "@/app/components/ClaimGuardLogo";
import VerifyEmailClient from "./VerifyEmailClient";

export const metadata = { title: "Verify email | ClaimGuard" };

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const sp = await searchParams;
  const raw = Array.isArray(sp.token) ? sp.token[0] : sp.token;
  const token = raw?.trim() || null;

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f4f6fa] px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6">
          <ClaimGuardLogo size="md" variant="light" subtitle="Email verification" />
        </div>
        <div className="panel p-6">
          <h1 className="mb-4 text-lg font-bold text-[#172b4d]">Account verification</h1>
          <VerifyEmailClient token={token} />
        </div>
      </div>
    </main>
  );
}

interface ClaimGuardLogoProps {
  size?: "sm" | "md";
  variant?: "light" | "dark";
  subtitle?: string;
  className?: string;
}

export default function ClaimGuardLogo({
  size = "md",
  variant = "light",
  subtitle,
  className = "",
}: ClaimGuardLogoProps) {
  const boxSize = size === "sm" ? "h-9 w-9" : "h-10 w-10";
  const titleClass =
    size === "sm"
      ? "text-sm font-bold"
      : "text-lg font-bold tracking-tight";
  const titleColor = variant === "dark" ? "text-white" : "text-[#172b4d]";
  const subtitleColor = variant === "dark" ? "text-slate-400" : "text-slate-500";

  return (
    <span className={`inline-flex items-center gap-3 ${className}`.trim()}>
      <span
        className={`flex ${boxSize} shrink-0 items-center justify-center overflow-hidden rounded-xl`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/brand/logo.png"
          alt="ClaimGuard logo"
          className="h-full w-full object-contain"
        />
      </span>
      <span>
        <span className={`block ${titleClass} ${titleColor}`}>ClaimGuard</span>
        {subtitle && (
          <span className={`block text-xs ${subtitleColor}`}>{subtitle}</span>
        )}
      </span>
    </span>
  );
}

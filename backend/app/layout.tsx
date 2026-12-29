import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ClaimGuard | Claims Operations",
  description:
    "Insurance claims processing and fraud-pattern investigation workspace.",
  applicationName: "ClaimGuard",
  icons: {
    icon: [
      { url: "/favicon.png", type: "image/png" },
      { url: "/brand/favicon.png", type: "image/png" },
    ],
    shortcut: [{ url: "/favicon.png", type: "image/png" }],
    apple: [{ url: "/brand/favicon.png", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    title: "ClaimGuard",
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = {
  themeColor: "#152b4d",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}

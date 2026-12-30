import type { Metadata } from "next";
import type { ReactNode } from "react";

import { AuthLinkCatcher } from "@/components/AuthLinkCatcher";
import { ThemeScript } from "@/components/ThemeScript";

import "./globals.css";

export const metadata: Metadata = {
  title: "LocalLeadLab Outbound CRM",
  description: "Phone-closer queue for Hunter leads",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <ThemeScript />
      </head>
      <body className="min-h-screen">
        <AuthLinkCatcher />
        {children}
      </body>
    </html>
  );
}

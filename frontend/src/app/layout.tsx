import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { Suspense } from "react";
import "./globals.css";
import { Providers } from "@/components/layout/Providers";
import { Sidebar } from "@/components/layout/Sidebar";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jbmono" });

export const metadata: Metadata = {
  title: "TRACE — Evidence-grounded incident investigation",
  description: "Detect, investigate and verify microservice incidents against original telemetry.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable}`}>
      <body>
        <Providers>
          <div className="flex min-h-screen">
            <Suspense fallback={<aside className="w-[218px] shrink-0 border-r border-line bg-surface" />}><Sidebar /></Suspense>
            <main className="min-w-0 flex-1 px-7 py-6"><Suspense fallback={<div className="skeleton h-64" />}>{children}</Suspense></main>
          </div>
        </Providers>
      </body>
    </html>
  );
}

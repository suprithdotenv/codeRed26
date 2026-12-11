"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Suspense, useState, type ReactNode } from "react";
import { ApiError } from "@/lib/api";
import { LiveProvider } from "@/lib/live";
import { InjectionDock } from "@/components/domain/InjectionProgress";

/** A 4xx will not change on retry, so only network and server errors are retried (once). */
export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, retry: (count, err) => count < 1 && !(err instanceof ApiError && err.status >= 400 && err.status < 500), refetchOnWindowFocus: false } } }));
  return <QueryClientProvider client={client}><LiveProvider>{children}<Suspense fallback={null}><InjectionDock /></Suspense></LiveProvider></QueryClientProvider>;
}

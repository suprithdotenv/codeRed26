import { Boxes } from "lucide-react";
import type { ServiceNode } from "@/lib/types";
import { SERVICE_ICON } from "./serviceMeta";

/** Icon for a service; unknown ids fall back to a generic box. */
export function ServiceIcon({ node, id, className, strokeWidth }: { node?: Pick<ServiceNode, "id" | "kind">; id?: string; className?: string; strokeWidth?: number }) {
  const key = node?.id ?? id ?? "";
  const I = SERVICE_ICON[key] ?? Boxes;
  return <I className={className} strokeWidth={strokeWidth} aria-hidden />;
}

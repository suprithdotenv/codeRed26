import { Boxes, CircleDollarSign, CreditCard, Database, Gauge, Mail, Megaphone, Package, ShoppingBag, ShoppingCart, Star, Truck, type LucideIcon } from "lucide-react";
import type { ServiceNode } from "@/lib/types";

export const SERVICE_ICON: Record<string, LucideIcon> = {
  frontend: ShoppingBag, checkoutservice: CreditCard, paymentservice: CreditCard, productcatalogservice: Package, recommendationservice: Star,
  adservice: Megaphone, cartservice: ShoppingCart, emailservice: Mail, shippingservice: Truck, currencyservice: CircleDollarSign, "redis-cart": Database, loadgenerator: Gauge,
};
export const iconFor = (s: Pick<ServiceNode, "id" | "kind">): LucideIcon => SERVICE_ICON[s.id] ?? (s.kind === "datastore" ? Database : s.kind === "client" ? Gauge : Boxes);

export type Layer = "entry" | "application" | "supporting";
export const LAYER_INFO: Record<Layer, { title: string; hint: string }> = {
  entry: { title: "Users and entry", hint: "Where traffic comes from" },
  application: { title: "Application", hint: "Services that call other services" },
  supporting: { title: "Supporting", hint: "Services and data stores that answer calls" },
};

/** Layer by role in the real dependency graph: nothing calls it = entry; it calls others = application; it only answers calls = supporting. */
export function layerOf(n: ServiceNode): Layer {
  if (!n.callers.length) return "entry";
  return n.callees.length ? "application" : "supporting";
}

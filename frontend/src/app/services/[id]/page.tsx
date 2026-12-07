"use client";
import { use } from "react";
import { ServiceDetail } from "@/components/service/ServiceDetail";

export default function ServicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <ServiceDetail id={id} />;
}

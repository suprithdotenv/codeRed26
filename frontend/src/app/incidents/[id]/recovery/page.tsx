import { redirect } from "next/navigation";

/** Kept so existing links still work: recovery now lives under the incident's Response tab. */
export default async function RecoveryRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/incidents/${id}?tab=response`);
}

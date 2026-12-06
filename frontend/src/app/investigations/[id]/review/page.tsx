import { redirect } from "next/navigation";

/** Kept so existing links still work: review now lives under the incident's Investigation tab. */
export default async function ReviewRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/incidents/${id}?tab=investigation`);
}

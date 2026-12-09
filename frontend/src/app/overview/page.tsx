import { redirect } from "next/navigation";

/** Overview and the Command Center are one page now, at "/". Old links to /overview land there. */
export default function OverviewRedirect() {
  redirect("/");
}

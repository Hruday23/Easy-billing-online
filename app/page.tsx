import { redirect } from "next/navigation";

/** Sends the root URL directly to the primary admin billing screen. */
export default function Home() {
  redirect("/admin/pos");
}

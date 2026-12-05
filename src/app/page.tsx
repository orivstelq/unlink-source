import { headers } from "next/headers";
import { currentIdentity } from "@/server/auth/identity";
import { EntryView } from "./entry-view";

export const dynamic = "force-dynamic";

export default async function Home() {
  const signedIn = await currentIdentity(await headers()).then(() => true, () => false);
  return <EntryView signedIn={signedIn}/>;
}

import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ROOM_SLUG_PATTERN } from "@/lib/post-policy";
import { runtimeDatabaseTarget } from "@/server/db/clients";
import { getPublicRoom } from "@/server/db/content";
import { FeedView, type Search } from "../../feed-view";
export default async function Room({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Search }) {
  const { slug } = await params;
  if (slug.length > 40 || !ROOM_SLUG_PATTERN.test(slug)) notFound();
  const room = await getPublicRoom(slug, runtimeDatabaseTarget());
  if (!room) notFound();
  return <Suspense fallback={<p role="status">Opening the conversation…</p>}><FeedView room={room} searchParams={searchParams}/></Suspense>;
}

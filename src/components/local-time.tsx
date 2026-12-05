"use client";

import { useSyncExternalStore } from "react";
import { communityTime } from "@/lib/community-time";

const subscribe = () => () => {};
const browser = () => true;
const server = () => false;

export function LocalTime({ value }: { value: string }) {
  const localized = useSyncExternalStore(subscribe, browser, server);
  const exact = new Date(value).toISOString();
  return <time dateTime={exact} title={exact} aria-label={exact}>
    {localized ? new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(value)) : communityTime(value)}
  </time>;
}

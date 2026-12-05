"use client";
import { PageError } from "@/components/page-error";

export default function ErrorPage({reset}: {reset: () => void}) {
  return <PageError reset={reset} title="Community unavailable" message="Try again in a moment."/>;
}

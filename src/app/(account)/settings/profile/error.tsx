"use client";
import { PageError } from "@/components/page-error";

export default function ErrorPage({reset}: {reset: () => void}) {
  return <PageError reset={reset} title="Profile settings unavailable" message="Your changes have not been confirmed."/>;
}

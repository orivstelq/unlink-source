"use client";
import { PageError } from "@/components/page-error";

export default function ErrorPage({reset}: {reset: () => void}) {
  return <PageError reset={reset} title="Search unavailable" message="Try again or clear your search." link={{href:"/explore",label:"Reset search"}}/>;
}

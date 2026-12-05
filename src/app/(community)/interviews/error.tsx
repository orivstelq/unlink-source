"use client";
import { PageError } from "@/components/page-error";

export default function ErrorPage({reset}: {reset: () => void}) {
  return <PageError reset={reset} title="Interview Vault unavailable" message="The interview list could not be loaded." link={{href:"/interviews",label:"Interview Vault"}}/>;
}

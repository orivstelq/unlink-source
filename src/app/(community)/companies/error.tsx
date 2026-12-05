"use client";
import { PageError } from "@/components/page-error";

export default function ErrorPage({reset}: {reset: () => void}) {
  return <PageError reset={reset} title="Company directory unavailable" message="The directory could not be loaded." link={{href:"/companies",label:"Company directory"}}/>;
}

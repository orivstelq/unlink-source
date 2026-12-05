import HomepagePreview from "@/components/homepage-preview";
import { notFound } from "next/navigation";

export default function Preview() {
  if (process.env.NODE_ENV === "production") notFound();
  return <HomepagePreview/>;
}

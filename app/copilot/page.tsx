import type { Metadata } from "next";
import { CopilotApp } from "@/components/copilot/CopilotApp";

export const metadata: Metadata = {
  title: "Tombola: talk to the copilot",
};

export default async function CopilotPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { start } = await searchParams;
  return <CopilotApp mode={start === "website" ? "website" : "chat"} />;
}

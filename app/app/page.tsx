import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Desk from "../components/Desk";
import { Nav } from "../components/Chrome";
import { isMock } from "@/lib/server/scout";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your desk · Vex" };

export default async function DeskPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Old links used /app?demo=1; the demo has its own address now
  if ((await searchParams).demo === "1") redirect("/demo");
  return (
    <>
      <div className="grain" aria-hidden />
      <Nav mock={isMock()} app />
      <div className="desk">
        <Desk mode="real" />
      </div>
    </>
  );
}

import type { Metadata } from "next";
import Desk from "../components/Desk";
import { Nav } from "../components/Chrome";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Demo desk · Vex" };

export default function DemoPage() {
  return (
    <>
      <div className="grain" aria-hidden />
      <Nav app demo />
      <div className="desk">
        <Desk mode="demo" />
      </div>
    </>
  );
}

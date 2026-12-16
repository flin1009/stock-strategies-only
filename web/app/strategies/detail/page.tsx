"use client";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import StrategyDetailClient from "@/components/StrategyDetailClient";

function DetailInner() {
  const searchParams = useSearchParams();
  const id = searchParams.get("id") || "";
  return <StrategyDetailClient id={id} />;
}

export default function StrategyDetailQueryPage() {
  return (
    <Suspense fallback={<div className="card text-muted">載入中…</div>}>
      <DetailInner />
    </Suspense>
  );
}

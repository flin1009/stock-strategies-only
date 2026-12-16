import StrategyDetailClient from "@/components/StrategyDetailClient";

export function generateStaticParams() {
  return [
    { id: "default" },
    { id: "conservative" },
    { id: "vcp" },
    { id: "bb_trend" },
  ];
}

export default async function StrategyDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <StrategyDetailClient id={id} />;
}

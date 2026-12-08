import MapApp from "@/components/MapApp";
import sitesFile from "@/data/sites.json";

export default function Home() {
  const meta = sitesFile as unknown as { count: number; generatedAt: string };
  return <MapApp initialSiteCount={meta.count} dataGeneratedAt={meta.generatedAt} />;
}

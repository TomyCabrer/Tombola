import { notFound } from "next/navigation";
import { getLanding } from "@/app/lib/landing-store";
import { GeneratedLanding } from "@/app/components/GeneratedLanding";

interface Props {
  params: Promise<{ id: string }>;
}


export default async function LandingPage({ params }: Props) {
  const { id } = await params;
  const landing = await getLanding(id);
  if (!landing) notFound();
  const { content, html } = landing;

  if (html) {
    return (
      <div className="landing-framed">
        <iframe
          src={`/l/${id}/site`}
          title={content.product_name}
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
          className="landing-frame"
        />
      </div>
    );
  }

  return <GeneratedLanding content={content} id={id} />;
}

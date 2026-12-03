import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { founderSecrets } from "@/app/lib/founder";
import { getLanding } from "@/app/lib/landing-store";
import { BrainGlyph } from "@/components/copilot/BrainGlyph";
import { TONE } from "@/components/copilot/tone";
import { LaunchOffer, LiveFeed } from "./LiveFeed";
import { CreemStep, SiteStep } from "./Steps";

export const metadata: Metadata = { title: "Founder dashboard", referrer: "no-referrer", robots: "noindex" };

/** The copilot's stages: the founder arrives here at the last one. */
const STAGES = ["Interview", "Research", "Pricing", "Checkout"];
const CHECKLIST = [
  "Your product is live",
  "Your website is on your own domain",
  "Privacy policy and terms of service are on the site",
  "A support email is on the site and matches your Creem account",
  "Pricing and what you sell are easy to find",
  "No invented reviews or customer counts",
];
const idx = (n: number) => String(n).padStart(2, "0");
const PERIOD = { monthly: " / month", yearly: " / year", one_time: "" };

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export default async function FounderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const secrets = await founderSecrets(id);
  const landing = secrets && (await getLanding(id));
  if (!secrets || !landing) notFound();

  const { content } = landing;
  const existing = landing.mode === "existing";
  const snippet = content.tiers
    .map((t, i) => {
      const checkout = escapeHtml(landing.creem.tiers[i]?.checkout_url ?? "#");
      return `<div>
  <h3>${escapeHtml(t.name)}</h3>
  <p>${content.currency} ${t.price}${PERIOD[t.billing_period]}</p>
  <ul>${t.features.map((f) => `<li>${escapeHtml(f)}</li>`).join("")}</ul>
  <a href="${checkout}" data-creem-checkout data-creem-url="${checkout}">${escapeHtml(t.cta_text)}</a>
</div>`;
    })
    .concat('<script src="https://www.creem.io/embed.js" defer></script>')
    .join("\n");

  const previewLabel = existing ? "Preview pricing page" : landing.html ? "Open your site" : "Preview payment page";

  return (
    <main className="fd">
      <nav className="fd-bar" aria-label="Tombola">
        <Link href="/" className="fd-wordmark">
          <BrainGlyph cols={9} rows={4} fontPx={5} color={TONE.idle} />
          tombola
        </Link>
        <ol className="fd-stages" aria-label="Stages">
          {STAGES.map((label, i) => {
            const current = i === STAGES.length - 1;
            return (
              <li key={label} className="fd-stage" data-state={current ? "current" : "done"} aria-current={current ? "step" : undefined}>
                <span className="fd-stage-idx">{idx(i + 1)}</span>
                {label}
              </li>
            );
          })}
        </ol>
      </nav>

      <div className="fd-wrap">
        <header className="fd-head">
          <div>
            <p className="fd-kicker">
              Your launch <span className="fd-tag">Creem test mode</span>
            </p>
            <h1 className="fd-title">{content.product_name}</h1>
            {content.tagline && <p className="fd-lede">{content.tagline}</p>}
          </div>
          <a
            href={`/l/${id}`}
            target="_blank"
            rel="noopener noreferrer"
            className={existing || landing.html ? "fd-btn fd-btn-primary" : "fd-btn"}
          >
            {previewLabel} <span aria-hidden="true">↗</span>
          </a>
        </header>

        {landing.siteError && (
          <p role="status" className="fd-alert">
            The custom site could not be generated ({landing.siteError}). Your page uses the standard template.
          </p>
        )}

        <section className="fd-card">
          <h2 className="fd-card-head">1. Your website</h2>
          <div className="fd-card-body">
            {existing ? (
              <>
                <p className="fd-note">
                  Paste this where you want pricing to appear on your site. Checkout opens in a pop-up.
                </p>
                <pre className="fd-pre">{snippet}</pre>
              </>
            ) : landing.html ? (
              <>
                <p className="fd-note">Claude generated this custom site. Payments still use the protected checkout flow.</p>
                <a href={`/l/${id}`} target="_blank" rel="noopener noreferrer" className="fd-link">
                  Open your site <span aria-hidden="true">↗</span>
                </a>
              </>
            ) : (
              <>
                <SiteStep id={id} />
                <p className="fd-note fd-small">
                  The local payment page stays available as a fallback while Lovable builds the public site.
                </p>
              </>
            )}
          </div>
        </section>

        <section className="fd-card">
          <h2 className="fd-card-head">2. Your Creem account</h2>
          <div className="fd-card-body">
            <p className="fd-note">
              Your store and its products are ready. Connect before {new Date(secrets.expiresAt).toUTCString()} to keep
              them. Every sale on your site then shows up in your Creem dashboard.
            </p>
            <CreemStep token={secrets.claimToken} />
            <div className="fd-step">
              <p className="fd-note fd-small">Launch offer</p>
              <LaunchOffer id={id} code={secrets.discountCode} />
            </div>
          </div>
          <dl className="fd-rows">
            {secrets.features.map((f, i) => (
              <div key={f.name} className="fd-row">
                <span className="fd-row-idx">{idx(i + 1)}</span>
                <dt className="fd-row-label">{f.name}</dt>
                <dd className="fd-row-value">{f.detail}</dd>
              </div>
            ))}
          </dl>
        </section>

        {/* The integrated Operate/webhook lane keeps its own live view; Creem remains the canonical dashboard. */}
        <LiveFeed id={id} />

        <section className="fd-card">
          <h2 className="fd-card-head">3. Take real payments</h2>
          <div className="fd-card-body">
            <p className="fd-note">Creem reviews every store. Check each of these yourself:</p>
          </div>
          <ol className="fd-checklist">
            {CHECKLIST.map((item, i) => (
              <li key={item}>
                <span className="fd-row-idx">{idx(i + 1)}</span>
                {item}
              </li>
            ))}
          </ol>
          <div className="fd-card-body fd-card-foot">
            <p className="fd-note">
              Once approved, <code>creem catalog promote</code> copies these products, plans and codes to live. Run it
              yourself: this app never asks for live keys. Then replace the payment links on your site with live ones.
            </p>
            <p className="fd-note">
              Next in your Creem dashboard: affiliate program, short links with QR codes, and a hosted storefront.
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}

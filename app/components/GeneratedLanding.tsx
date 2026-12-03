import type { LandingContent } from "@/app/types";

interface Props {
  content: LandingContent;
  id: string;
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  SEK: "kr",
  NOK: "kr",
  DKK: "kr",
  CHF: "Fr",
};

function currencySymbol(code: string): string {
  return CURRENCY_SYMBOLS[code] ?? `${code} `;
}

function periodLabel(period: string): string {
  if (period === "yearly") return "/ year";
  if (period === "one_time") return " one-time";
  return "/ month";
}

export function GeneratedLanding({ content, id }: Props) {
  const symbol = currencySymbol(content.currency ?? "USD");
  const checkoutUrl = (tierName: string) =>
    `/l/${id}/buy/${content.tiers.findIndex((tier) => tier.name === tierName)}`;
  const featuredTier = content.tiers.find((tier) => tier.is_featured) ?? content.tiers[0];

  return (
    <main className="landing-page">
      <nav className="landing-nav">
        <span className="landing-brand">{content.product_name}</span>
        {featuredTier ? (
          <a className="landing-nav-cta" href={checkoutUrl(featuredTier.name)} target="_blank" rel="noopener noreferrer">
            {content.primary_cta}
          </a>
        ) : null}
      </nav>

      <section className="landing-hero">
        <p className="landing-kicker">A new offer for a proven pain</p>
        <h1>{content.tagline}</h1>
        <p className="landing-subtitle">{content.hero_subtitle}</p>
        {featuredTier ? (
          <a className="landing-primary" href={checkoutUrl(featuredTier.name)} target="_blank" rel="noopener noreferrer">
            {content.primary_cta} →
          </a>
        ) : null}
      </section>

      <section className="landing-section">
        <h2>What you get</h2>
        <div className="landing-features">
          {content.features.map((feature) => (
            <article className="landing-feature" key={feature.title}>
              <span className="landing-feature-icon">{feature.emoji}</span>
              <h3>{feature.title}</h3>
              <p>{feature.description}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-pricing-section">
        <div className="landing-pricing-heading">
          <h2>{content.pricing_headline}</h2>
          <p>No hidden fees. Cancel any time.</p>
        </div>
        <div className="landing-tiers">
          {content.tiers.map((tier) => (
            <article className={tier.is_featured ? "landing-tier landing-tier-featured" : "landing-tier"} key={tier.name}>
              {tier.is_featured ? <span className="landing-tier-badge">Most popular</span> : null}
              <p className="landing-tier-name">{tier.name}</p>
              <div className="landing-price-row">
                <span className="landing-price">{symbol}{tier.price}</span>
                <span className="landing-period">{periodLabel(tier.billing_period)}</span>
              </div>
              <p className="landing-tier-description">{tier.description}</p>
              <ul>
                {tier.features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
              <a className="landing-tier-cta" href={checkoutUrl(tier.name)} target="_blank" rel="noopener noreferrer">
                {tier.cta_text}
              </a>
            </article>
          ))}
        </div>
      </section>

      <footer className="landing-footer">
        <strong>{content.product_name}</strong>
        <p>{content.footer_line}</p>
        <small>Built with Tombola Founder Copilot</small>
      </footer>
    </main>
  );
}

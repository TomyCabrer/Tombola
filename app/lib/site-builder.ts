export type SiteBuilder = "lovable" | "claude" | "template";

/**
 * Lovable is the product default. SITE_BUILDER is the explicit modern control;
 * TOMBOLA_BLOCKC_SITE_MODE remains for the integration's existing smoke/strict
 * configuration when no modern value is set.
 */
export function resolveSiteBuilder(siteBuilder?: string, legacySiteMode?: string): SiteBuilder {
  if (siteBuilder === "lovable" || siteBuilder === "claude" || siteBuilder === "template") return siteBuilder;
  if (legacySiteMode === "claude" || legacySiteMode === "template") return legacySiteMode;
  return "lovable";
}

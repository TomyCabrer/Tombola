import type { DesignBrief, DesignTokens } from "@/app/types";

const HEX = /^#[0-9a-f]{6}$/i;
const COLORS = ["background", "surface", "text", "accent", "accent_text"] as const;
const HABIT_FONTS = ["fraunces", "inter"];

function rgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Pale with a yellow-to-orange tint: oat, kraft, paper, cream. */
export function isCream(hex: string): boolean {
  const [r, g, b] = rgb(hex);
  return luminance(hex) > 0.7 && r >= g && g > b && r - b >= 8 && r - b <= 64;
}

function near(a: string, b: string): boolean {
  const [x, y] = [rgb(a), rgb(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 48;
}

const sameFont = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Unreadable or malformed tokens must not reach the page. */
export function readabilityProblems(t: DesignTokens): string[] {
  const bad = COLORS.filter((key) => !HEX.test(t[key]));
  if (bad.length) return [`Not #rrggbb colors: ${bad.join(", ")}`];
  const problems: string[] = [];
  const pairs = [["text", "background"], ["text", "surface"], ["accent_text", "accent"]] as const;
  for (const [fg, bg] of pairs) {
    const ratio = contrast(t[fg], t[bg]);
    if (ratio < 4.5) problems.push(`${fg} on ${bg} has contrast ${ratio.toFixed(1)}, needs 4.5`);
  }
  for (const font of [t.display_font, t.body_font]) {
    if (!/^[A-Za-z0-9 ]{2,40}$/.test(font)) problems.push(`"${font}" is not a plain Google Fonts family name`);
  }
  return problems;
}

/** Habits and repeats. Founder wishes outrank these, so they are skipped when given. */
export function samenessProblems(t: DesignTokens, recent: DesignBrief[]): string[] {
  const problems: string[] = [];
  if (isCream(t.background)) problems.push(`Background ${t.background} is cream or paper again`);
  for (const font of [t.display_font, t.body_font]) {
    if (HABIT_FONTS.includes(font.trim().toLowerCase())) problems.push(`${font} is overused`);
  }
  const past = recent.flatMap((b) => (b.tokens && readabilityProblems(b.tokens).length === 0 ? [b.tokens] : []));
  if (past.some((p) => near(p.background, t.background) && near(p.accent, t.accent))) {
    problems.push("Background and accent nearly match a recent site");
  }
  if (past[0] && sameFont(past[0].display_font, t.display_font)) {
    problems.push(`${t.display_font} was the last site's display font`);
  }
  return problems;
}

/** Tokens the generated page doesn't use. */
export function missingTokens(html: string, t: DesignTokens): string[] {
  const page = html.toLowerCase();
  return [t.background, t.accent, t.display_font, t.body_font].filter((v) => !page.includes(v.toLowerCase()));
}

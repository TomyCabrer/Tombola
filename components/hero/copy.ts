/** Hero copy. Edit here; the canvas lays it out on the glyph grid. */

export interface HeroCta {
  label: string;
  href: string;
}

export interface HeroCopy {
  title: string;
  primary: string;
  support: string;
  ctas: readonly HeroCta[];
}

export const HERO_COPY: HeroCopy = {
  title: "TOMBOLA",
  primary: "Your copilot to shipping your idea.",
  support:
    "Tombola interviews founders, stress-tests the market, designs pricing, and turns approval into a working checkout.",
  ctas: [
    { label: "start with your website", href: "/copilot?start=website" },
    { label: "talk to the copilot", href: "/copilot" },
  ],
};

"use client";

import { useEffect, useState } from "react";
import type { BlockBPayload } from "@/app/types";
import { blockBPayloadOf, fetchResearchResult, founderPath, generateLanding } from "@/components/copilot/handoff";

const EXAMPLE_PAYLOAD = {
  profile: {
    name: "ShiftSwap",
    one_liner: "Shift scheduling for independent cafes where staff swap shifts among themselves and the owner only approves.",
    problem: "Owners of small cafes build the weekly rota in spreadsheets and group chats, and lose hours every week to last-minute swap requests.",
    target_customer: { segment: "smb", geography: ["Finland", "Sweden", "Germany"] },
    current_alternative: "Spreadsheets and WhatsApp groups",
    business_model_guess: "Monthly subscription per location",
    unit_costs: [{ driver: "hosting and SMS notifications", cost_per_unit: 3.5, unit: "location per month", currency: "EUR" }],
    founder_expectations: { market_size: "Tens of thousands of independent cafes in the Nordics and Germany", competitors: ["7shifts", "Deputy"], revenue_goal: "EUR 10k monthly recurring revenue within 12 months" },
    stage: "prototype",
    round: 1,
    confirmed_by_user: true,
  },
  decision: {
    decision: "build",
    scores: { market: 5, competition: 3, differentiation: 4, unit_economics: 3, willingness_to_pay: 5, founder_fit: 3 },
    justifications: [],
    questions_for_founder: [],
    suggested_changes: [],
    reasoning_summary: "Strong market, proven willingness to pay. Opportunity in affordable per-location pricing for tiny operators.",
    level: "yes",
    metrics: {
      direct_competitors: 7,
      strong_direct_competitors: 3,
      paid_competitors: 9,
      free_only_competitors: 0,
      currency: "EUR",
      unit_cost: 3.5,
      price_floor: 11.67,
      market_prices: { count: 6, min: 2, median: 18, max: 35 },
      founder_price: null,
    },
    flags: [],
    round: 1,
  },
};

export default function DemoPage() {
  const [json, setJson] = useState(JSON.stringify(EXAMPLE_PAYLOAD, null, 2));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [handoffNote, setHandoffNote] = useState("");
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [style, setStyle] = useState("");

  useEffect(() => {
    const sessionId = new URLSearchParams(window.location.search).get("sessionId");
    if (!sessionId) return;
    let cancelled = false;
    setHandoffNote("Loading the confirmed research result from the copilot session…");
    void fetchResearchResult(sessionId)
      .then((researchResult) => {
        const payload = blockBPayloadOf(researchResult);
        if (!cancelled) {
          setJson(JSON.stringify(payload, null, 2));
          setHandoffNote("Research result loaded. Review it, then generate the landing and checkout explicitly.");
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setHandoffNote("");
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function generate() {
    setLoading(true);
    setError("");
    try {
      const pasted = JSON.parse(json) as BlockBPayload;
      const wished = style.trim();
      const payload: BlockBPayload = mode === "new" && wished ? { ...pasted, style: wished } : pasted;
      const data = await generateLanding(payload, mode);
      window.location.assign(founderPath(data.founder_url));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setLoading(false);
    }
  }

  return (
    <main className="landing-demo">
      <div className="landing-demo-card">
        <p className="landing-kicker">Block C integration demo</p>
        <h1>Generate a landing page and Creem checkout</h1>
        <p>
          Paste a Block B payload, or open this page from a completed copilot research session. Copy uses Claude,
          Ollama or the deterministic fallback; Lovable builds the site when connected, with Claude HTML still
          available as an explicit builder choice.
        </p>
        {handoffNote ? <p className="landing-handoff-note">{handoffNote}</p> : null}
        <textarea value={json} onChange={(event) => setJson(event.target.value)} spellCheck={false} />
        {error ? <pre className="landing-demo-error">{error}</pre> : null}
        <label className="landing-existing-toggle">
          <input
            type="checkbox"
            checked={mode === "existing"}
            onChange={(event) => setMode(event.target.checked ? "existing" : "new")}
          />
          I already have a website: just add payments
        </label>
        <label className="landing-style-field">
          <span>How should it look? (optional)</span>
          <input
            type="text"
            value={style}
            onChange={(event) => setStyle(event.target.value)}
            maxLength={500}
            disabled={mode === "existing"}
            placeholder="Dark and playful, like a comic. Leave empty to let the designer decide."
          />
        </label>
        <button type="button" onClick={generate} disabled={loading}>
          {loading ? "Building pricing, checkout and dashboard…" : "Generate landing page →"}
        </button>
        <p className="landing-demo-note">Copy/pricing → Creem catalog → Lovable site build → founder dashboard</p>
      </div>
    </main>
  );
}

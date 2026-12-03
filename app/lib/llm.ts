import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-opus-5-5";

async function ask(
  prompt: string,
  maxTokens: number,
  effort: "low" | "medium",
  format?: Anthropic.Beta.BetaJSONOutputFormat,
): Promise<string> {
  if (!process.env.ANTHROPIC_API_KEY?.startsWith("sk-ant-")) {
    throw new Error("ANTHROPIC_API_KEY is missing or not an Anthropic key. Set it in .env.local.");
  }
  const response = await new Anthropic().beta.messages
    .stream({
      model: MODEL,
      max_tokens: maxTokens,
      output_config: { effort, ...(format && { format }) },
      // Safety-classifier declines are retried on another Claude model server-side.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [{ role: "user", content: prompt }],
    })
    .finalMessage();
  console.log(`Claude usage: ${response.usage.input_tokens} in, ${response.usage.output_tokens} out`);
  if (response.stop_reason !== "end_turn") {
    throw new Error(`Claude stopped early: ${response.stop_reason}`);
  }
  return response.content.map((block) => (block.type === "text" ? block.text : "")).join("");
}

/** JSON matching `schema`, written by Claude. */
export async function generateJson<T>(prompt: string, schema: Record<string, unknown>): Promise<T> {
  return JSON.parse(await ask(prompt, 16000, "medium", { type: "json_schema", schema })) as T;
}

/** Low effort: a full page at medium took over five minutes, past browser timeouts. */
export async function generateText(prompt: string): Promise<string> {
  return ask(prompt, 64000, "low");
}

import { readabilityProblems, samenessProblems } from "@/app/lib/design";
import { generateJson } from "@/app/lib/llm";
import { BRIEF_SCHEMA, buildBriefPrompt, styleOf } from "@/app/lib/lovable";
import type { BlockBPayload, DesignBrief } from "@/app/types";

/** One retry for unreadable or repeated looks; unreadable tokens are dropped, never used. */
export async function writeBrief(payload: BlockBPayload, recent: DesignBrief[]): Promise<DesignBrief> {
  const prompt = buildBriefPrompt(payload, recent);
  const wished = styleOf(payload) !== "";
  const check = (brief: DesignBrief) =>
    brief.tokens
      ? [...readabilityProblems(brief.tokens), ...(wished ? [] : samenessProblems(brief.tokens, recent))]
      : ["tokens are missing"];

  let brief = await generateJson<DesignBrief>(prompt, BRIEF_SCHEMA);
  let problems = check(brief);
  if (problems.length) {
    console.log(`Design brief retried: ${problems.join("; ")}`);
    brief = await generateJson<DesignBrief>(
      `${prompt}\n\nYour last direction was refused:\n- ${problems.join("\n- ")}\nReturn a direction without these problems.`,
      BRIEF_SCHEMA,
    ).catch((err) => {
      console.error("Design brief retry failed, keeping the first:", err);
      return brief;
    });
    problems = check(brief);
  }
  if (problems.length) console.warn(`Design brief kept with: ${problems.join("; ")}`);
  if (brief.tokens && readabilityProblems(brief.tokens).length) {
    return { ...brief, tokens: undefined };
  }
  return brief;
}

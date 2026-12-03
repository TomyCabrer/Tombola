import type { IdeaProfile } from '../contracts/intake.ts';
import { buildResearchInput, type KeenableInputBundle, type ResearchPlan } from '../research/planner.mjs';
import { renderBrief } from '../research/brief.mjs';
import { createAnthropicExpansionCompletion, type ExpansionCompletion } from './research-expansion.ts';

export interface ResearchArtifacts {
  schema_version: 'copilot-research-input/v1';
  generated_at: string;
  plan: ResearchPlan;
  bundle: KeenableInputBundle;
  brief: string;
}

export type ResearchPlanner = (profile: IdeaProfile) => Promise<ResearchArtifacts>;

export async function generateResearchArtifacts(
  profile: IdeaProfile,
  options: { complete?: ExpansionCompletion | null } = {},
): Promise<ResearchArtifacts> {
  // Default: Claude expands the query set when an Anthropic key is configured.
  // Pass `complete: null` to force deterministic-only planning. Whatever the
  // model does, the planner validates it and deterministic queries remain.
  const complete = options.complete !== undefined ? options.complete : createAnthropicExpansionCompletion();
  const { plan, bundle } = await buildResearchInput(structuredClone(profile), complete ? { complete: complete as (request: unknown) => Promise<{ text: string }> } : {});
  return {
    schema_version: 'copilot-research-input/v1',
    generated_at: new Date().toISOString(),
    plan,
    bundle,
    brief: renderBrief(bundle),
  };
}

export function researchArtifactSummary(artifacts: ResearchArtifacts): {
  planId: string;
  queryCount: number;
  objectiveCount: number;
  budget: KeenableInputBundle['plan']['budget'];
  topSearches: { id: string; family: string; query: string }[];
} {
  return {
    planId: artifacts.bundle.plan_id,
    queryCount: artifacts.bundle.queries.length,
    objectiveCount: artifacts.plan.objectives.length,
    budget: artifacts.plan.budget,
    topSearches: artifacts.bundle.queries.slice(0, 3).map((query) => ({
      id: query.id,
      family: query.family,
      query: query.search.query,
    })),
  };
}

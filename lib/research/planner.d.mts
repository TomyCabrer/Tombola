export interface ResearchBudget {
  max_searches: number;
  reserved_followups: number;
  max_fetches: number;
  results_per_search: number;
}

export interface ResearchQuery {
  id: string;
  priority: number;
  family: string;
  anchor_ids: string[];
  origin: string;
  purpose: string;
  fetch_prompt: string;
  search: {
    query: string;
    max_results: number;
  };
}

export interface ResearchPlan {
  schema_version: 'research-plan/v1';
  profile_id: string;
  confirmed_at: string;
  subject: Record<string, unknown>;
  anchors: unknown[];
  budget: ResearchBudget;
  objectives: unknown[];
  coverage: Record<string, unknown>;
  execution: Record<string, unknown>;
  source_rule: string;
}

export interface KeenableInputBundle {
  schema_version: 'keenable-input/v1';
  plan_id: string;
  plan: ResearchPlan;
  expansion_status: string;
  queries: ResearchQuery[];
}

export function buildResearchInput(
  profile: unknown,
  options?: {
    budget?: Partial<ResearchBudget>;
    complete?: (request: unknown) => Promise<{ text: string }>;
    expansion?: unknown;
  },
): Promise<{ plan: ResearchPlan; bundle: KeenableInputBundle }>;

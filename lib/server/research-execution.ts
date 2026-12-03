import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { IdeaProfile, ProfileField, UnitCost } from '../contracts/intake.ts';

const execFileAsync = promisify(execFile);

export type ResearchExecutionMode = 'auto' | 'live' | 'demo' | 'off';
export type ResearchExecutionKind = 'live' | 'demo';
export type ResearchDepth = 'scout' | 'validate' | 'deep';

export interface ResearchResultSummary {
  verdict: string;
  decision: string;
  scorePassed: number | null;
  scoreTotal: number | null;
  coverageMet: boolean | null;
  competitors: number;
  competitorsWithPricing: number | null;
  marketSizeFigures: number;
  questions: string[];
  suggestedChanges: string[];
  reasoningSummary: string;
  confidence: string | null;
  evidenceStages: string[];
  evidenceStopReason: string | null;
  openEvidenceClasses: string[];
  gapCount: number;
  openQuestionCount: number;
  sample: boolean;
}

export interface ResearchExecutionResult {
  schema_version: 'copilot-research-result/v1';
  mode: ResearchExecutionKind;
  started_at: string;
  completed_at: string;
  summary: ResearchResultSummary;
  result: unknown;
}

export type ResearchExecutor = (profile: IdeaProfile, researchInput?: unknown) => Promise<ResearchExecutionResult>;

interface ExecuteOptions {
  mode?: ResearchExecutionMode;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  researchInput?: unknown;
}

export async function executeBlockBResearch(profile: IdeaProfile, options: ExecuteOptions = {}): Promise<ResearchExecutionResult> {
  const startedAt = new Date().toISOString();
  const mode = await resolveExecutionMode(options.mode ?? parseMode(process.env.TOMBOLA_RESEARCH_MODE) ?? 'auto', options.env ?? process.env, options.cwd ?? process.cwd());
  if (mode === 'off') throw new Error('research execution is disabled');

  const output = mode === 'live'
    ? await runLiveBlockB(profile, options.cwd ?? process.cwd(), options.env ?? process.env, options.researchInput)
    : await readDemoBlockBResult(options.cwd ?? process.cwd(), options.env ?? process.env);

  return {
    schema_version: 'copilot-research-result/v1',
    mode,
    started_at: startedAt,
    completed_at: new Date().toISOString(),
    summary: summarizeBlockBResult(output, mode === 'demo'),
    result: output,
  };
}

export function toBlockBProfile(profile: IdeaProfile): Record<string, unknown> {
  const customer = knownValue(profile.fields.target_customer);
  const unitCosts = (knownValue(profile.fields.unit_costs) ?? [])
    .filter((cost): cost is UnitCost => Boolean(cost) && typeof cost.cost_per_unit === 'number')
    .map((cost) => ({
      driver: cost.driver,
      cost_per_unit: cost.cost_per_unit,
      unit: cost.unit ?? '',
      currency: cost.currency === 'unknown' ? 'USD' : cost.currency,
    }));

  const flat: Record<string, unknown> = {
    name: knownValue(profile.fields.name) ?? '',
    one_liner: knownValue(profile.fields.one_liner) ?? '',
    problem: knownValue(profile.fields.problem) ?? '',
    target_customer: {
      segment: customer?.segment ?? '',
      geography: customer?.geography ?? [],
      ...(customer?.description ? { description: customer.description } : {}),
    },
    current_alternative: knownValue(profile.fields.current_alternative) ?? '',
    business_model_guess: knownValue(profile.fields.business_model) ?? '',
    unit_costs: unitCosts,
    founder_expectations: {
      market_size: knownValue(profile.fields.market_size_expectation) ?? '',
      competitors: knownValue(profile.fields.competitor_hypotheses) ?? [],
      revenue_goal: knownValue(profile.fields.revenue_goal) ?? '',
    },
    stage: knownValue(profile.fields.stage) ?? 'idea',
    round: 1,
    confirmed_by_user: profile.confirmation.confirmed_by_user === true,
  };

  copyUsefulExtra(flat, 'differentiation', knownValue(profile.fields.differentiation));
  copyUsefulExtra(flat, 'acquisition_strategy', knownValue(profile.fields.acquisition_strategy));
  copyUsefulExtra(flat, 'pricing_signal', knownValue(profile.fields.pricing_signal));
  copyUsefulExtra(flat, 'traction_signal', knownValue(profile.fields.traction_signal));
  copyUsefulExtra(flat, 'funding_status', knownValue(profile.fields.funding_status));
  if (profile.website_url) flat.website_url = profile.website_url;
  return flat;
}

function copyUsefulExtra(target: Record<string, unknown>, key: string, value: unknown): void {
  if (typeof value === 'string' && value.trim()) target[key] = value.trim();
}

function knownValue<T>(field: ProfileField<T> | undefined): T | null {
  if (!field || field.status !== 'known') return null;
  return field.value;
}

function parseMode(value: string | undefined): ResearchExecutionMode | null {
  return value === 'auto' || value === 'live' || value === 'demo' || value === 'off' ? value : null;
}

async function resolveExecutionMode(mode: ResearchExecutionMode, env: NodeJS.ProcessEnv, cwd: string): Promise<ResearchExecutionKind | 'off'> {
  if (mode === 'off') return 'off';
  if (mode === 'live' || mode === 'demo') return mode;
  if (env.ANTHROPIC_API_KEY?.trim()) return 'live';
  try {
    const envFile = await readFile(join(resolve(cwd, 'research'), '.env'), 'utf8');
    if (/^\s*ANTHROPIC_API_KEY\s*=\s*\S+/m.test(envFile)) return 'live';
  } catch {
    // No research/.env: demo mode remains available without credentials.
  }
  return 'demo';
}

async function readDemoBlockBResult(cwd: string, env: NodeJS.ProcessEnv): Promise<unknown> {
  const configured = (env.TOMBOLA_RESEARCH_DEMO_RESULT ?? 'staged/shiftswap-qwen-plan-scout.json')
    .replace(/^research[\\/]examples[\\/]/, '')
    .replaceAll('\\', '/');
  const parts = configured.split('/').filter(Boolean);
  if (parts.length === 0 || parts.includes('..') || configured.startsWith('/') || /^[A-Za-z]:/.test(configured)) {
    throw new Error('TOMBOLA_RESEARCH_DEMO_RESULT must name a JSON file inside research/examples');
  }
  if (!parts.at(-1)?.endsWith('.json')) {
    throw new Error('TOMBOLA_RESEARCH_DEMO_RESULT must end in .json');
  }
  const file = join(resolve(cwd), 'research', 'examples', ...parts);
  return JSON.parse(await readFile(file, 'utf8'));
}

const DEPTH_TIMEOUT_MS: Record<ResearchDepth, number> = {
  scout: 8 * 60 * 1000,
  validate: 11 * 60 * 1000,
  deep: 15 * 60 * 1000,
};

function parseResearchDepth(value: string | undefined): ResearchDepth {
  if (value === undefined || value.trim() === '') return 'scout';
  const normalized = value.trim().toLowerCase();
  if (normalized === 'scout' || normalized === 'validate' || normalized === 'deep') return normalized;
  throw new Error('TOMBOLA_RESEARCH_DEPTH must be scout, validate, or deep');
}

export function blockBResearchArgs(inputPath: string, outputPath: string, depth: ResearchDepth, planPath?: string): string[] {
  const args = ['run', 'research', '--', inputPath, '--out', outputPath, '--depth', depth, '--handoff='];
  if (planPath) args.push('--plan', planPath);
  return args;
}

async function runLiveBlockB(profile: IdeaProfile, cwd: string, env: NodeJS.ProcessEnv, researchInput?: unknown): Promise<unknown> {
  const depth = parseResearchDepth(env.TOMBOLA_RESEARCH_DEPTH ?? env.RESEARCH_DEPTH);
  const timeout = DEPTH_TIMEOUT_MS[depth];
  const researchDir = resolve(cwd, 'research');
  if (!existsSync(join(researchDir, 'node_modules', '.bin', 'tsx'))) {
    throw new Error('Block B dependencies are not installed; run `cd research && npm ci` before live research');
  }

  const work = await mkdtemp(join(tmpdir(), 'tombola-blockb-'));
  try {
    const inputPath = join(work, 'idea-profile.json');
    const outputPath = join(work, 'research-result.json');
    await writeFile(inputPath, JSON.stringify(structuredClone(profile), null, 2) + '\n');
    let planPath: string | undefined;
    if (researchInput) {
      planPath = join(work, 'keenable-input.json');
      await writeFile(planPath, JSON.stringify(structuredClone(researchInput), null, 2) + '\n');
    }
    const args = blockBResearchArgs(inputPath, outputPath, depth, planPath);

    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    try {
      await execFileAsync(npm, args, {
        cwd: researchDir,
        env: { ...env, BLOCK_C_URL: '' },
        encoding: 'utf8',
        timeout,
        maxBuffer: 4 * 1024 * 1024,
      });
    } catch (error) {
      const stderr = typeof (error as { stderr?: unknown })?.stderr === 'string' ? (error as { stderr: string }).stderr : '';
      const detail = stderr.trim().split('\n').slice(-5).join(' ').slice(0, 700);
      const timedOut = (error as { killed?: unknown; signal?: unknown }).killed === true || (error as { signal?: unknown }).signal === 'SIGTERM';
      const minutes = Math.round(timeout / 60000);
      throw new Error(
        timedOut
          ? `Block B research run exceeded the ${minutes}-minute ${depth}-depth budget${detail ? `: ${detail}` : ''}`
          : `Block B research run failed${detail ? `: ${detail}` : ''}`,
      );
    }

    return JSON.parse(await readFile(outputPath, 'utf8'));
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

function summarizeBlockBResult(output: unknown, sample: boolean): ResearchResultSummary {
  const root = objectAt(output);
  const report = objectAt(root.report);
  const decision = objectAt(root.decision);
  const coverage = objectAt(report.coverage);
  const evidenceCoverage = objectAt(report.evidence_coverage);
  const score = objectAt(decision.score);
  const competitors = Array.isArray(report.competitors) ? report.competitors.length : 0;
  const marketSizeFigures = Array.isArray(report.market_size) ? report.market_size.length : 0;
  const questions = Array.isArray(decision.questions_for_founder) ? decision.questions_for_founder.filter(isText).slice(0, 4) : [];
  const changes = Array.isArray(decision.suggested_changes) ? decision.suggested_changes.filter(isText).slice(0, 4) : [];

  return {
    verdict: textOr(decision.level, 'unknown'),
    decision: textOr(decision.decision, 'unknown'),
    scorePassed: numberOrNull(score.passed),
    scoreTotal: numberOrNull(score.total),
    coverageMet: typeof report.coverage_met === 'boolean' ? report.coverage_met : null,
    competitors,
    competitorsWithPricing: numberOrNull(coverage.competitors_with_pricing),
    marketSizeFigures,
    questions,
    suggestedChanges: changes,
    reasoningSummary: textOr(decision.reasoning_summary, ''),
    confidence: typeof decision.confidence === 'string' ? decision.confidence : null,
    evidenceStages: textArray(evidenceCoverage.stages),
    evidenceStopReason: typeof evidenceCoverage.stop_reason === 'string' ? evidenceCoverage.stop_reason : null,
    openEvidenceClasses: textArray(evidenceCoverage.open),
    gapCount: Array.isArray(decision.gaps) ? decision.gaps.length : 0,
    openQuestionCount: Array.isArray(report.open_questions) ? report.open_questions.length : 0,
    sample,
  };
}

function objectAt(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function textArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isText) : [];
}

function textOr(value: unknown, fallback: string): string {
  return isText(value) ? value : fallback;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

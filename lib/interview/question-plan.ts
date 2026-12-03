import type { GapAnalysis, IdeaProfile, InterviewPlan, InterviewQuestion, ProfileFieldName } from '../contracts/intake.ts';
import { PROFILE_FIELD_NAMES } from '../contracts/intake.ts';
import { fieldRule } from './gap-analysis.ts';

interface QuestionTemplate {
  question: string;
  why: string;
  answer_hint: string;
}

interface QuestionGroup {
  key: string;
  fields: ProfileFieldName[];
  question: string;
  why: string;
  answer_hint: string;
}

const QUESTION_TEMPLATES: Record<ProfileFieldName, QuestionTemplate> = {
  name: {
    question: 'What should we call this idea or company for now?',
    why: 'Used as a label in research and downstream objects.',
    answer_hint: 'A short product or company name.',
  },
  one_liner: {
    question: 'In one sentence: what are you building, for whom, and where?',
    why: 'A concise description anchors the rest of the analysis.',
    answer_hint: 'One plain-language sentence.',
  },
  problem: {
    question: 'What painful problem does it solve, and what does that problem cost customers today in time, money, or risk?',
    why: 'Required for competitor search and market research.',
    answer_hint: 'One or two sentences describing the pain and its cost.',
  },
  solution: {
    question: 'When someone uses the product, what actually happens step by step?',
    why: 'Required to compare the idea with existing alternatives.',
    answer_hint: 'Describe the workflow or product behavior, not just the vision.',
  },
  target_customer: {
    question: 'Who are the first customers you would target, and where are they?',
    why: 'Required for market sizing, competitor search, and pricing.',
    answer_hint: 'For example: independent cafés with 4–12 staff in Finland, Sweden, and Germany.',
  },
  current_alternative: {
    question: 'What do those customers use instead, and what do they pay for that workaround or competitor?',
    why: 'Needed to assess switching cost, urgency, and willingness to pay.',
    answer_hint: 'A competitor, spreadsheet, manual process, agency, or “nothing”.',
  },
  business_model: {
    question: 'Place your bet: what would you charge, and how — subscription, usage-based, one-time, per-seat, or something else?',
    why: 'Required before pricing analysis or checkout generation.',
    answer_hint: 'For example: €19 per location each month, $0.01 per request, or unsure.',
  },
  pricing_signal: {
    question: 'Is there any real pricing signal already: public pricing, a pilot quote, or a price customers reacted to?',
    why: 'Explicit pricing evidence helps anchor later pricing analysis.',
    answer_hint: 'Paste the price/model or say none exists.',
  },
  unit_costs: {
    question: 'Roughly what does it cost you to serve one customer, order, request, location, or other unit of usage?',
    why: 'Required to calculate a pricing floor and gross margin.',
    answer_hint: 'For example: €3.50 per location per month, $0.002 per AI request, or unknown.',
  },
  market_size_expectation: {
    question: 'How many potential customers do you believe are in the first market, even if the estimate is rough?',
    why: 'We compare founder expectations with sourced market research.',
    answer_hint: 'A rough count or qualitative description is fine; do not invent precision.',
  },
  competitor_hypotheses: {
    question: 'Which products, agencies, spreadsheets, or workarounds should Tombola compare this against?',
    why: 'These become seed hypotheses for competitor research.',
    answer_hint: 'A comma-separated list, or say none/unknown.',
  },
  revenue_goal: {
    question: 'Where do you want this to be in 12 months: revenue, customers, and countries?',
    why: 'Needed to align pricing and launch recommendations with your goals.',
    answer_hint: 'For example: first 10 paying customers, €10k MRR, or validation in two countries.',
  },
  funding_status: {
    question: 'What is your funding or runway situation?',
    why: 'Useful context for launch urgency and pricing risk.',
    answer_hint: 'Bootstrapped, pre-seed, grant-funded, unsure, or prefer not to say.',
  },
  traction_signal: {
    question: 'Has anyone shown they would pay: pilots, preorders, revenue, waitlist signups, or strong customer commitments?',
    why: 'Explicit traction changes research and pricing confidence.',
    answer_hint: 'Numbers are helpful, but a plain-language answer is fine.',
  },
  stage: {
    question: 'Where are you today with this: idea, prototype, live users, or revenue?',
    why: 'Research and launch advice differ for ideas, prototypes, live products, and revenue-generating products.',
    answer_hint: 'One of: idea, prototype, live with users, or live with revenue.',
  },
  differentiation: {
    question: 'What do you believe will be meaningfully different? Tombola will check whether competitors already do it.',
    why: 'Useful for positioning against competitors.',
    answer_hint: 'A specific difference in customer, workflow, price, distribution, or technology.',
  },
  acquisition_strategy: {
    question: 'How will you get your first 100 customers?',
    why: 'A reachable distribution hypothesis is essential to judging whether the idea can work.',
    answer_hint: 'Channels, communities, partnerships, sales motion, or founder access.',
  },
};

const QUESTION_GROUPS: QuestionGroup[] = [
  {
    key: 'pain-and-product',
    fields: ['problem', 'solution'],
    question: 'What painful problem does this solve, what does that cost customers today, and in one sentence what does the product do about it?',
    why: 'The pain and concrete product behavior are the minimum context for useful market research.',
    answer_hint: 'Pain/cost first, then one plain-language product sentence.',
  },
  {
    key: 'customer-and-alternative',
    fields: ['target_customer', 'current_alternative'],
    question: 'Who are the first customers you would target, where are they, and what do they use for this today?',
    why: 'Customer, geography, and current behavior determine market size, competitors, and willingness to pay.',
    answer_hint: 'For example: independent cafés in Finland and Germany; they use spreadsheets and WhatsApp.',
  },
  {
    key: 'positioning-and-competition',
    fields: ['competitor_hypotheses', 'differentiation'],
    question: 'Which competitors or workarounds should we compare this against, and what do you believe will be meaningfully different?',
    why: 'Tombola uses these hypotheses to search for direct competitors and test whether the claimed difference already exists.',
    answer_hint: 'Name alternatives first, then state the specific difference you want checked.',
  },
  {
    key: 'pricing-and-cost',
    fields: ['business_model', 'pricing_signal', 'unit_costs'],
    question: 'Place your bet: what would you charge and how, and roughly what does one customer, order, request, or location cost you to serve?',
    why: 'Price hypothesis plus unit cost are needed for pricing-floor and gross-margin analysis.',
    answer_hint: 'For example: €19 per location monthly; hosting and SMS cost €3.50 per location monthly.',
  },
  {
    key: 'stage-and-traction',
    fields: ['stage', 'traction_signal'],
    question: 'Where are you today — idea, prototype, live users, or revenue — and has anyone shown they would pay?',
    why: 'Stage and willingness-to-pay evidence calibrate both research confidence and launch advice.',
    answer_hint: 'Include pilots, preorders, revenue, waitlist numbers, or strong customer commitments if any.',
  },
  {
    key: 'growth-and-goal',
    fields: ['acquisition_strategy', 'revenue_goal', 'market_size_expectation'],
    question: 'How will you get your first 100 customers, where do you want this to be in 12 months, and how many potential customers do you believe are in the first market?',
    why: 'Distribution and the 12-month goal determine whether the market and pricing plan can realistically work.',
    answer_hint: 'Founder access, channels or partnerships; a concrete 12-month outcome; then a rough market count.',
  },
];

export function createInterviewPlan(
  profile: IdeaProfile,
  gaps: GapAnalysis,
  options: { maxQuestions?: number; round?: number } = {},
): InterviewPlan {
  const maxQuestions = Math.max(1, Math.min(options.maxQuestions ?? 6, 7));
  const requiredGaps = [...gaps.missing_required, ...gaps.uncertain_required].sort((a, b) => b.priority - a.priority);
  const requiredRemaining = new Set(requiredGaps.map((gap) => gap.field));
  const unavailable = new Set(PROFILE_FIELD_NAMES.filter((field) => profile.fields[field].status !== 'known'));
  const covered = new Set<ProfileFieldName>();
  const questions: InterviewQuestion[] = [];

  const groups = QUESTION_GROUPS
    .map((group) => {
      const targets = group.fields.filter((field) => unavailable.has(field) && !covered.has(field));
      const requiredTargets = targets.filter((field) => requiredRemaining.has(field));
      return { group, targets, requiredTargets, priority: Math.max(0, ...requiredTargets.map((field) => fieldRule(field).priority)) };
    })
    .filter(({ targets, requiredTargets }) => targets.length >= 2 && requiredTargets.length > 0)
    .sort((a, b) => b.priority - a.priority);

  for (const { group, targets, requiredTargets, priority } of groups) {
    if (questions.length >= maxQuestions) break;
    const primary = requiredTargets[0] ?? targets[0];
    questions.push({
      id: `q${String(questions.length + 1).padStart(3, '0')}-${group.key}`,
      field: primary,
      priority,
      question: group.question,
      fields: targets,
      why: group.why,
      answer_hint: group.answer_hint,
    });
    for (const field of targets) covered.add(field);
  }

  for (const gap of requiredGaps) {
    if (questions.length >= maxQuestions) break;
    if (covered.has(gap.field)) continue;
    const template = QUESTION_TEMPLATES[gap.field];
    questions.push({
      id: `q${String(questions.length + 1).padStart(3, '0')}-${gap.field}`,
      field: gap.field,
      priority: gap.priority,
      question: template.question,
      fields: [gap.field],
      why: template.why || fieldRule(gap.field).reason,
      answer_hint: template.answer_hint,
    });
    covered.add(gap.field);
  }

  return {
    schema_version: 'interview-plan/v1',
    round: options.round ?? 1,
    questions,
    budget: {
      max_questions: maxQuestions,
      estimated_minutes: Math.min(4, Math.max(1, Math.ceil(questions.length * 0.65))),
    },
  };
}

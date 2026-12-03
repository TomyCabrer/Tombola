/**
 * TEMP: example sessions for the sidebar, so the preview shows a filled-in
 * interview and a playback without typing through one. They are labelled as
 * examples in the UI. Delete with mockClient.ts once a real backend can list a
 * founder's sessions.
 */

import { ask, msg, question } from "./mockClient";
import { PROFILE_FIELDS, emptyProfile, type InterviewState, type Message, type ProfileField, type ProfileKey } from "./types";

export interface ExampleSession {
  id: string;
  title: string;
  state: InterviewState;
}

function profileWith(values: Partial<Record<ProfileKey, string>>): ProfileField[] {
  return emptyProfile().map((f) => ({ ...f, value: values[f.key] ?? null }));
}

const invoiceAnswers: Record<ProfileKey, string> = {
  product: "A tool that chases unpaid invoices for freelance designers with polite, escalating reminders.",
  customer: "Freelance designers in the UK and EU, billing 5 to 30 clients a year. Today they nag by email.",
  business_model: "Subscription, around £9 a month.",
  costs: "Email sending and a small LLM call per reminder, under 20p per customer a month.",
  market: "Maybe 2M freelance designers in Europe. Competitors: a few dunning tools and the reminders built into accounting software.",
  acquisition: "Two freelance design Slack communities I'm active in, about 8k members, plus a referral discount.",
  goals: "£10k MRR within 12 months, bootstrapped.",
  stage: "Prototype",
};

function invoiceSession(): InterviewState {
  const messages: Message[] = [];
  for (const f of PROFILE_FIELDS) {
    messages.push(msg("copilot", question(f.key)));
    messages.push(msg("founder", invoiceAnswers[f.key]));
  }
  const profile = profileWith(invoiceAnswers);
  messages.push(
    msg("copilot", "Here's what I understood.", {
      playback: {
        round: 1,
        summary: "Confirm it and I'll start researching the market, or correct anything that's off.",
        fields: profile,
      },
    }),
  );
  return {
    stage: "interview",
    round: 1,
    messages,
    profile,
    asking: null,
    awaitingConfirmation: true,
    confirmed: false,
    correcting: false,
  };
}

function climbingSession(): InterviewState {
  const answers = {
    product: "A marketplace that matches climbers with certified coaches for one-off sessions.",
    customer: "Indoor climbers in big cities who have plateaued after a year or two.",
    business_model: "15% commission on each booked session.",
  };
  return {
    stage: "interview",
    round: 1,
    messages: [
      msg("copilot", question("product")),
      msg("founder", answers.product),
      msg("copilot", question("customer")),
      msg("founder", answers.customer),
      msg("copilot", question("business_model")),
      msg("founder", answers.business_model),
      ask("costs"),
    ],
    profile: profileWith(answers),
    asking: "costs",
    awaitingConfirmation: false,
    confirmed: false,
    correcting: false,
  };
}

export function exampleSessions(): ExampleSession[] {
  return [
    { id: "example-invoices", title: "Invoice chasing for freelance designers", state: invoiceSession() },
    { id: "example-climbing", title: "Marketplace for climbing coaches", state: climbingSession() },
  ];
}

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createDemo } from "../src/operate/demo";
import { createOperateHandler } from "../src/operate/server";

/**
 * Writes one example of every response the Operate server gives, from the
 * demo company, to `examples/operate/`. The interface can be built against
 * these files without a server running.
 *
 *   npm run operate:examples
 */

const out = join("examples", "operate");
mkdirSync(out, { recursive: true });

const demo = await createDemo();
const id = demo.companyId!;
const handler = createOperateHandler({ services: [demo.service] });
const call = async (method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> => {
  const response = await handler(new Request(`http://operate.local${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) }));
  return response.json();
};
const save = (name: string, value: unknown) => {
  writeFileSync(join(out, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`);
  console.error(`  ${name}.json`);
};

console.error(`Demo company ${id}. Writing to ${out}/`);
save("companies", await call("GET", "/companies"));
save("snapshot", await call("GET", `/companies/${id}`));
const monthAgo = new Date(Date.now() - 35 * 86_400_000).toISOString();
save("snapshot-frozen", await call("GET", `/companies/${id}?at=${encodeURIComponent(monthAgo)}`));
save("timeline", await call("GET", `/companies/${id}/timeline`));
save("sales", await call("GET", `/companies/${id}/sales`));
save("impact", await call("GET", `/companies/${id}/impact`));
save("backfill", await call("POST", `/companies/${id}/backfill`, { months: 18, points: 6 }));
// The first check after the history reveals three competitors cutting prices, which makes a proposal.
const tick = (await call("POST", `/companies/${id}/tick`, {})) as { snapshot: { proposals: Array<{ proposal_id: string; status: string }> } };
save("tick", tick);
save("proposals", await call("GET", `/companies/${id}/proposals`));
const open = tick.snapshot.proposals.find((proposal) => proposal.status === "proposed");
if (open) save("approve", await call("POST", `/companies/${id}/proposals/${open.proposal_id}/approve`, {}));
// Looking for new competitors finds the demo's made-up newcomer, as a candidate.
save("discover", await call("POST", `/companies/${id}/tick`, { jobs: ["discover"] }));
// The plan: a checkout link, then (the stand-in pays itself) an active plan.
save("plan-subscribe", await call("POST", `/companies/${id}/plan/subscribe`, {}));
save("plan-refresh", await call("POST", `/companies/${id}/plan/refresh`, {}));
// Keenable Monitors switched on: the next check makes them.
await call("POST", `/companies/${id}/settings`, { keenable_monitors: true });
save("tick-with-monitors", await call("POST", `/companies/${id}/tick`, { jobs: ["watch"] }));
// The market watch: the list and two months of signals, a check that finds today's news, and what followed earlier events.
save("signals", await call("GET", `/companies/${id}/signals`));
save("tick-signals", await call("POST", `/companies/${id}/tick`, { jobs: ["signals"] }));
const watched = (await call("GET", `/companies/${id}/signals`)) as { topics: Array<{ topic_id: string; area: string }> };
save("precedents", await call("GET", `/companies/${id}/precedents?topic=${watched.topics.find((topic) => topic.area === "costs")!.topic_id}`));
save("topics-add", await call("POST", `/companies/${id}/topics`, { action: "add", query: "Minimum wage changes for restaurant staff in Finland", area: "rules", why: "Dearer staff makes owners watch every shift." }));
save("memory", await call("GET", `/companies/${id}/memory?limit=40`));
save("search", await call("POST", "/search", { query: "shift scheduling software pricing", company_id: id }));
save("error", await call("GET", "/companies/no-such-company"));

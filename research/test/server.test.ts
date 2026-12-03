import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { RunCache, eventsFromResult, keyOfResult, runKey } from "../src/cache";
import { HandoffError, ResearchRequestError, requestDecision, requestResearch, sendToBlockC, toBlockCPayload, type ResearchMessage } from "../src/client";
import { parseIdeaProfile } from "../src/contracts";
import { comparableReport, type BlockBOptions, type BlockBResult } from "../src/index";
import { ProgressTracker } from "../src/progress";
import { createHandler, listen, type HandlerOptions } from "../src/server";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const example = (): BlockBResult => read("../examples/shiftswap.json");
const profile = () => read("../fixtures/idea-profile.json");

/** A stand-in for the run: three events, then the example's result with the profile it was given. */
function fakeRun(gate?: Promise<void>) {
  const calls: Array<{ profile: unknown; options: BlockBOptions }> = [];
  const run = async (given: unknown, options: BlockBOptions): Promise<BlockBResult> => {
    calls.push({ profile: given, options });
    options.onEvent?.({ type: "step", step: "plan" });
    options.onEvent?.({ type: "step", step: "research" });
    options.onEvent?.({ type: "search", query: "cafe scheduling software", results: 8, cached: false });
    if (gate) await gate;
    return { ...example(), profile: parseIdeaProfile(given) };
  };
  return { run, calls };
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://block-b.test${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

/** A JSON answer, loosely typed: these tests read a few fields of each. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (response: Response): Promise<any> => response.json();

async function lines(response: Response): Promise<ResearchMessage[]> {
  return (await response.text())
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ResearchMessage);
}

const handlerWith = (options: HandlerOptions) => createHandler({ replayMs: 0, env: {}, ...options });

test("health says what the server is set up with", async () => {
  const handler = handlerWith({ env: { ANTHROPIC_API_KEY: "x" } });
  const body = await json(await handler(new Request("http://block-b.test/health")));
  assert.equal(body.ok, true);
  assert.equal(body.anthropic_key, true);
  assert.equal(body.keenable_key, false);
});

test("a run streams its progress and ends on the result", async () => {
  const { run, calls } = fakeRun();
  const response = await handlerWith({ run })(post("/research", { profile: profile() }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /ndjson/);

  const messages = await lines(response);
  assert.deepEqual(messages.map((m) => m.type), ["event", "event", "event", "result"]);
  const search = messages[2]!;
  assert.equal(search.type === "event" && search.progress.steps[1]!.state, "active");
  assert.equal(search.type === "event" && search.progress.steps[0]!.state, "done");
  const last = messages[3]!;
  assert.ok(last.type === "result");
  assert.equal(last.cached, false);
  assert.equal(last.result.profile.name, "ShiftSwap");
  assert.deepEqual(last.progress.steps.map((s) => s.state), ["done", "done", "done", "done"]);
  assert.match(last.progress.steps[3]!.note ?? "", /passed \d of 6 checks/);
  assert.equal(calls.length, 1);
});

test("a profile that cannot be run is refused before anything is spent", async () => {
  const { run, calls } = fakeRun();
  const handler = handlerWith({ run });
  const unconfirmed = await handler(post("/research", { profile: { ...profile(), confirmed_by_user: false } }));
  assert.equal(unconfirmed.status, 409);
  assert.equal((await json(unconfirmed)).error.code, "not_confirmed");

  const empty = await handler(post("/research", { profile: { name: "X", confirmed_by_user: true } }));
  assert.equal(empty.status, 422);
  assert.equal((await json(empty)).error.code, "empty_idea");

  const badPlan = await handler(post("/research", { profile: profile(), research_input: { schema_version: "nope" } }));
  assert.equal((await json(badPlan)).error.code, "invalid_research_input");

  const noProfile = await handler(post("/research", {}));
  assert.equal(noProfile.status, 400);
  const notJson = await handler(new Request("http://block-b.test/research", { method: "POST", body: "{" }));
  assert.equal(notJson.status, 400);
  assert.equal(calls.length, 0);
});

test("the same idea is answered from the saved run, unless a fresh one is asked for", async () => {
  const { run, calls } = fakeRun();
  const handler = handlerWith({ run, cache: new RunCache(null) });

  const first = await lines(await handler(post("/research", { profile: profile() })));
  assert.equal(first.at(-1)!.type === "result" && first.at(-1)!.type, "result");

  const again = (await lines(await handler(post("/research", { profile: profile() })))).at(-1)!;
  assert.ok(again.type === "result");
  assert.equal(again.cached, true);
  assert.equal(calls.length, 1);

  // Key order in the request does not make it a different idea.
  const reordered = Object.fromEntries(Object.entries(profile()).reverse());
  const sameIdea = await json(await handler(post("/research", { profile: reordered, stream: false })));
  assert.equal(sameIdea.cached, true);

  const fresh = (await lines(await handler(post("/research", { profile: profile(), fresh: true })))).at(-1)!;
  assert.ok(fresh.type === "result");
  assert.equal(fresh.cached, false);
  assert.equal(calls.length, 2);

  // A changed profile is another idea.
  await lines(await handler(post("/research", { profile: { ...profile(), one_liner: "Something else entirely" } })));
  assert.equal(calls.length, 3);
});

test("a second request for an idea being researched joins the run", async () => {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const { run, calls } = fakeRun(gate);
  const handler = handlerWith({ run, maxConcurrentRuns: 1 });

  const first = await handler(post("/research", { profile: profile() }));
  const second = await handler(post("/research", { profile: profile() }));
  const other = await handler(post("/research", { profile: { ...profile(), name: "Another idea" } }));
  assert.equal(other.status, 429);
  assert.equal((await json(other)).error.code, "busy");

  open();
  const [a, b] = await Promise.all([lines(first), lines(second)]);
  assert.equal(a.at(-1)!.type, "result");
  assert.deepEqual(b.map((m) => m.type), a.map((m) => m.type));
  assert.equal(calls.length, 1);
});

test("a failed run ends the stream on an error the interface can show", async () => {
  const run = async (_: unknown, options: BlockBOptions): Promise<BlockBResult> => {
    options.onEvent?.({ type: "step", step: "plan" });
    throw new Error("Keenable is down");
  };
  const handler = handlerWith({ run });
  const messages = await lines(await handler(post("/research", { profile: profile() })));
  const last = messages.at(-1)!;
  assert.ok(last.type === "error");
  assert.equal(last.error.code, "internal");
  assert.equal(last.progress?.steps[0]!.state, "blocked");

  const waited = await handler(post("/research", { profile: profile(), stream: false }));
  assert.equal(waited.status, 500);
  assert.match((await json(waited)).error.message, /Keenable is down/);
});

test("the round, the earlier report and block A's plan reach the run", async () => {
  const { run, calls } = fakeRun();
  const handler = handlerWith({ run });
  const earlier = example();
  const response = await handler(
    post("/research", {
      profile: read("../fixtures/idea-profile-v1.json"),
      research_input: read("../fixtures/keenable-input.json"),
      previous: { report: earlier.report, decision: earlier.decision },
      stream: false,
    }),
  );
  assert.equal(response.status, 200);
  assert.equal((await json(response)).result.profile.name, "ShiftSwap");
  const { options } = calls[0]!;
  assert.equal(options.previous?.decision?.round, 1);
  assert.equal(options.previous?.report.competitors.length, earlier.report.competitors.length);
  assert.equal((options.researchInput as { schema_version: string }).schema_version, "keenable-input/v1");
});

test("only allowed browser origins may call, and a token is checked when set", async () => {
  const { run } = fakeRun();
  const handler = handlerWith({ run, allowedOrigins: ["http://localhost:3000"], token: "s3cret" });
  const auth = { authorization: "Bearer s3cret" };

  const stranger = await handler(post("/research", { profile: profile() }, { ...auth, origin: "https://evil.example" }));
  assert.equal(stranger.status, 403);

  const preflight = await handler(new Request("http://block-b.test/research", { method: "OPTIONS", headers: { origin: "http://localhost:3000" } }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "http://localhost:3000");

  const noToken = await handler(post("/research", { profile: profile() }));
  assert.equal(noToken.status, 401);

  const fine = await handler(post("/research", { profile: profile(), stream: false }, { ...auth, origin: "http://localhost:3000" }));
  assert.equal(fine.status, 200);
  assert.equal(fine.headers.get("access-control-allow-origin"), "http://localhost:3000");
});

test("the example run is offered as a saved run for the sample profile", async () => {
  const cache = new RunCache(null, [new URL("../examples", import.meta.url).pathname]);
  assert.ok(cache.size >= 1);
  assert.equal(keyOfResult(example()), runKey(parseIdeaProfile(profile())));

  const { run, calls } = fakeRun();
  const answer = await json(await handlerWith({ run, cache })(post("/research", { profile: profile(), stream: false })));
  assert.equal(answer.cached, true);
  assert.match(answer.cached_from, /shiftswap\.json$/);
  assert.equal(calls.length, 0);
});

test("a later round is found again by the key its run recorded", async () => {
  const round1 = example();
  // The earlier report as a file gives it and as the server parses it: the same key either way.
  const loaded = JSON.parse(JSON.stringify(round1.report));
  const round2Profile = parseIdeaProfile(read("../fixtures/idea-profile-round2.json"));
  const key = runKey(round2Profile, null, comparableReport(loaded));
  assert.equal(key, runKey(round2Profile, null, comparableReport({ ...loaded, an_unknown_field: 1 } as never)));
  assert.notEqual(key, runKey(round2Profile));

  const round2: BlockBResult = { ...round1, profile: round2Profile, decision: { ...round1.decision, round: 2 }, trace: { ...round1.trace, run_key: key } };
  assert.equal(keyOfResult(round2), key);
  // Without a recorded key a later round cannot be found again; a first round can.
  assert.equal(keyOfResult({ ...round2, trace: round1.trace }), null);
  assert.equal(keyOfResult(round1), runKey(round1.profile));

  const cache = new RunCache(null);
  cache.put(key, round2);
  const { run, calls } = fakeRun();
  const answer = await json(
    await handlerWith({ run, cache })(
      post("/research", { profile: read("../fixtures/idea-profile-round2.json"), previous: { report: round1.report, decision: round1.decision }, stream: false }),
    ),
  );
  assert.equal(answer.cached, true);
  assert.equal(answer.result.decision.round, 2);
  assert.equal(calls.length, 0);
});

test("a replay shows the run's steps and ends on its true totals", () => {
  const result = example();
  const tracker = new ProgressTracker();
  const events = eventsFromResult(result);
  assert.deepEqual(events.filter((e) => e.type === "step").map((e) => e.type === "step" && e.step), ["plan", "research", "report", "decision"]);
  assert.equal(events.filter((e) => e.type === "record" && e.kind === "competitor").length, result.report.competitors.length);
  for (const event of events) tracker.apply(event);
  const view = tracker.finish(result.decision, result.trace.keenable);
  assert.match(view.steps[1]!.note ?? "", new RegExp(`^${result.trace.keenable.searches} search`));
  assert.match(view.steps[1]!.note ?? "", new RegExp(`${result.trace.keenable.pages_read} pages? read`));
});

test("the rules run again on a saved fact sheet without a model", async () => {
  const saved = example();
  const handler = handlerWith({});
  const response = await handler(post("/decide", { profile: saved.profile, report: saved.report, assessment: saved.trace.assessment }));
  assert.equal(response.status, 200);
  const { decision } = await json(response);
  assert.equal(decision.level, saved.decision.level);
  assert.deepEqual(decision.checks, saved.decision.checks);

  const bad = await handler(post("/decide", { profile: saved.profile, report: { competitors: "none" }, assessment: saved.trace.assessment }));
  assert.equal(bad.status, 422);
});

test("the client reads a run over HTTP and hands block C what it takes", async () => {
  const { run } = fakeRun();
  const server = listen(handlerWith({ run, cache: new RunCache(null) }), { port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const seen: string[] = [];
    const { result, cached } = await requestResearch(`${base}/research`, { profile: profile() }, (progress) => {
      seen.push(progress.steps.map((s) => s.state[0]).join(""));
    });
    assert.equal(cached, false);
    assert.equal(result.decision.level, example().decision.level);
    assert.equal(seen.at(-1), "dddd");
    assert.ok(seen.length >= 4);
    assert.deepEqual(Object.keys(toBlockCPayload(result)), ["profile", "report", "decision"]);

    const replayed = await requestResearch(`${base}/research`, { profile: profile(), replay_ms: 0 });
    assert.equal(replayed.cached, true);

    const decision = await requestDecision(`${base}/decide`, { profile: result.profile, report: result.report, assessment: result.trace.assessment });
    assert.equal(decision.level, result.decision.level);

    await assert.rejects(
      requestResearch(`${base}/research`, { profile: { ...profile(), confirmed_by_user: false } }),
      (error: unknown) => error instanceof ResearchRequestError && error.code === "not_confirmed" && error.status === 409,
    );
  } finally {
    server.close();
  }
});

// --- The hand-off to block C -------------------------------------------------

const BLOCK_C = "http://localhost:3000/api/generate-landing";

/** The example's result with the verdict turned into a "build". */
const buildResult = (): BlockBResult => {
  const result = example();
  return { ...result, decision: { ...result.decision, decision: "build", level: "yes", iterate_reason: null } };
};

/** A stand-in for block C that records what it was sent. */
function fakeBlockC(answer: () => Response = () => Response.json({ id: "abc123", content: {}, creem: { claim_url: "https://creem.io/claim?token=t" } })) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const send = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return answer();
  }) as typeof fetch;
  return { send, calls };
}

test("a build verdict goes to block C as profile, report and decision", async () => {
  const blockC = fakeBlockC();
  const landing = await sendToBlockC(buildResult(), { url: BLOCK_C, fetch: blockC.send });
  assert.equal(landing?.id, "abc123");
  assert.equal(landing?.landing_url, "http://localhost:3000/l/abc123");
  assert.equal(landing?.claim_url, "https://creem.io/claim?token=t");
  assert.equal(blockC.calls[0]!.url, BLOCK_C);
  assert.deepEqual(Object.keys(blockC.calls[0]!.body), ["profile", "report", "decision"]);
  assert.equal((blockC.calls[0]!.body.decision as { decision: string }).decision, "build");
});

test("any other verdict is not sent to block C", async () => {
  const blockC = fakeBlockC();
  assert.notEqual(example().decision.decision, "build");
  assert.equal(await sendToBlockC(example(), { url: BLOCK_C, fetch: blockC.send }), null);
  assert.equal(blockC.calls.length, 0);
});

test("a hand-off block C refuses says why", async () => {
  const refused = fakeBlockC(() => Response.json({ error: "Ollama error: model not found" }, { status: 500 }));
  await assert.rejects(sendToBlockC(buildResult(), { url: BLOCK_C, fetch: refused.send }), (error: unknown) => {
    return error instanceof HandoffError && /answered 500: Ollama error: model not found/.test(error.message);
  });
  const down = (async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof fetch;
  await assert.rejects(sendToBlockC(buildResult(), { url: BLOCK_C, fetch: down }), /could not be reached/);
  const noId = fakeBlockC(() => Response.json({ content: {} }));
  await assert.rejects(sendToBlockC(buildResult(), { url: BLOCK_C, fetch: noId.send }), /without the id/);
});

test("with block C set up, the server hands a build verdict over and says where the landing page is", async () => {
  const blockC = fakeBlockC();
  const run = async (given: unknown): Promise<BlockBResult> => ({ ...buildResult(), profile: parseIdeaProfile(given) });
  const handler = handlerWith({ run, blockCUrl: BLOCK_C, fetch: blockC.send });

  const messages = await lines(await handler(post("/research", { profile: profile() })));
  const last = messages.at(-1)!;
  assert.ok(last.type === "result");
  assert.ok(last.handoff && "id" in last.handoff);
  assert.equal(last.handoff.landing_url, "http://localhost:3000/l/abc123");
  assert.equal(last.progress.steps.length, 5);
  assert.deepEqual(last.progress.steps[4], { label: "Build the landing page and checkout", state: "done", note: "http://localhost:3000/l/abc123" });
  assert.deepEqual(
    messages.filter((m) => m.type === "event" && m.event.type === "handoff").map((m) => m.type === "event" && m.event.type === "handoff" && m.event.state),
    ["started", "done"],
  );
  assert.equal(blockC.calls.length, 1);

  // A failed hand-off still delivers the research: the result carries the reason.
  const broken = fakeBlockC(() => Response.json({ error: "Creem sandbox failed" }, { status: 500 }));
  const failed = await json(await handlerWith({ run, blockCUrl: BLOCK_C, fetch: broken.send })(post("/research", { profile: profile(), stream: false })));
  assert.equal(failed.result.decision.decision, "build");
  assert.match(failed.handoff.error, /Creem sandbox failed/);
});

test("a verdict that goes back to the founder is never handed to block C", async () => {
  const blockC = fakeBlockC();
  const { run } = fakeRun();
  const answer = await json(await handlerWith({ run, blockCUrl: BLOCK_C, fetch: blockC.send })(post("/research", { profile: profile(), stream: false })));
  assert.equal(answer.result.decision.decision, "iterate");
  assert.equal("handoff" in answer, false);
  assert.equal(blockC.calls.length, 0);
});

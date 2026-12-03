import { type Server, createServer } from "node:http";
import { Readable } from "node:stream";
import { ZodError } from "zod";
import type { JobName } from "./contracts";
import { JOBS } from "./contracts";
import { CreemError } from "./creem";
import { OperateError, type OperateService } from "./service";

/**
 * The Operate step over HTTP, for the interface and the other blocks.
 * GET and POST only; JSON in and out; errors are `{ error: { code, message } }`.
 *
 *   GET  /health
 *   GET  /companies                            the companies taken on
 *   POST /companies                            take one on: block B's result, plus block C's store when there is one
 *   GET  /companies/:id[?at=ISO]               the snapshot the dashboard polls; with `at`, frozen at that moment
 *   POST /companies/:id/settings               pricing mode, guardrails, intervals
 *   POST /companies/:id/tick                   check now: sales (Creem), competitors (Keenable), pricing rules
 *   GET  /companies/:id/timeline               series for charts: our price, the market, sales, markers
 *   GET  /companies/:id/sales                  the sales report
 *   GET  /companies/:id/impact                 before and after every price move, ours and theirs
 *   POST /companies/:id/backfill               fill in past competitor prices from Keenable Time Machine
 *   GET  /companies/:id/proposals              every price proposal
 *   POST /companies/:id/proposals/:pid/approve | reject | revert
 *   POST /companies/:id/pricing/evaluate       run the pricing rules now
 *   POST /companies/:id/pricing/set            the founder sets the price by hand
 *   POST /companies/:id/competitors            add a competitor, or stop or resume watching one
 *   POST /companies/:id/topics                 what the scout watches the web for: add, remove, pause, resume, suggest
 *   GET  /companies/:id/signals                what it found (?topic= &area= &since= &limit=)
 *   GET  /companies/:id/precedents             what followed earlier events on a topic or in an area (?topic= | ?area=, &window_days=)
 *   POST /companies/:id/monitors               pause, resume or delete the company's Keenable monitors
 *   GET  /companies/:id/plan                   the founder's subscription to the agent team, as Creem has it now
 *   POST /companies/:id/plan/subscribe         a Creem checkout link for the plan
 *   POST /companies/:id/plan/refresh           ask Creem whether it was paid
 *   GET  /companies/:id/memory                 the shared log: what every agent saw and did
 *   POST /companies/:id/memory                 add a note to it
 *   POST /companies/:id/ask                    a question to the operator, the agent the founder talks to
 *   POST /search                               Keenable as a search engine; `as_of` searches the past
 *
 *   POST /webhooks/creem/:id                   Creem's webhooks, checked by signature; makes the sales be read at once
 *
 * Not built yet, answering 501: POST /webhooks/keenable.
 *
 * `createOperateHandler` is a plain Request -> Response function. `listen` puts it on a port.
 * This file imports nothing from block B's run, so the Operate server starts whatever state that code is in.
 */

export interface OperateHandlerOptions {
  /** The services answering. A company is looked for in each in turn; new companies go to the first. */
  services: OperateService[];
  /** Browser origins allowed to call. A request without an Origin header is always let through. */
  allowedOrigins?: string[];
  /** When set, every call but /health must send `Authorization: Bearer <token>`. */
  token?: string;
  /** Path the routes sit under, e.g. "/operate". Default: none. */
  basePath?: string;
  maxBodyBytes?: number;
}

export const DEFAULT_OPERATE_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"];
const NOT_BUILT = "This route is part of the contract and is not built yet.";

class BadRequest extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

function describe(error: unknown): { status: number; error: { code: string; message: string } } {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof OperateError) return { status: error.status, error: { code: error.code, message } };
  if (error instanceof BadRequest) return { status: error.status, error: { code: "invalid_request", message } };
  if (error instanceof ZodError) {
    const issues = error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");
    return { status: 422, error: { code: "invalid_request", message: `The request does not match the contract: ${issues}` } };
  }
  if (error instanceof CreemError) return { status: 502, error: { code: `creem_${error.code}`, message } };
  return { status: 500, error: { code: "internal", message } };
}

export function createOperateHandler(options: OperateHandlerOptions): (request: Request) => Promise<Response> {
  const { services } = options;
  const primary = services[0];
  if (!primary) throw new Error("createOperateHandler needs at least one service.");
  const allowed = options.allowedOrigins ?? DEFAULT_OPERATE_ORIGINS;
  const maxBody = options.maxBodyBytes ?? 8_000_000;
  const base = (options.basePath ?? "").replace(/\/+$/, "");

  const serviceOf = (companyId: string): OperateService => services.find((service) => service.store.getCompany(companyId)) ?? primary;

  const readJson = async (request: Request): Promise<Record<string, unknown>> => {
    const text = await request.text();
    if (text.length > maxBody) throw new BadRequest("The request body is too large.", 413);
    if (!text.trim()) return {};
    try {
      const body: unknown = JSON.parse(text);
      if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Error("not an object");
      return body as Record<string, unknown>;
    } catch {
      throw new BadRequest("The request body is not a JSON object.");
    }
  };

  const dateOf = (value: string | null, name: string): Date | undefined => {
    if (!value) return undefined;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new BadRequest(`\`${name}\` is not a date.`);
    return date;
  };

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    const originAllowed = origin !== null && (allowed.includes("*") || allowed.includes(origin));
    const headers: Record<string, string> = originAllowed
      ? { "access-control-allow-origin": origin, "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type, authorization, accept", vary: "origin" }
      : {};
    const respond = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), { status, headers: { ...headers, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

    if (origin !== null && !originAllowed) {
      return respond(403, { error: { code: "origin_not_allowed", message: `Calls from ${origin} are not allowed. Add it to OPERATE_ALLOWED_ORIGINS where the Operate server runs.` } });
    }
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });

    let path = url.pathname.replace(/\/+$/, "") || "/";
    if (base) {
      if (path !== base && !path.startsWith(`${base}/`)) return respond(404, { error: { code: "not_found", message: `Operate answers under ${base}.` } });
      path = path.slice(base.length) || "/";
    }
    const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
    const get = request.method === "GET";
    const post = request.method === "POST";

    try {
      if (get && (path === "/" || path === "/health")) {
        return respond(200, {
          ok: true,
          service: "founder-copilot operate",
          modes: services.map((service) => service.mode),
          companies: services.flatMap((service) => service.store.listCompanies()).length,
        });
      }
      if (options.token && parts[0] !== "webhooks" && request.headers.get("authorization") !== `Bearer ${options.token}`) {
        return respond(401, { error: { code: "unauthorized", message: "Send the server's token as `Authorization: Bearer <token>`." } });
      }

      if (post && parts[0] === "webhooks" && parts[1] === "creem" && parts[2] && parts.length === 3) {
        // The signature is over the bytes as sent, so the body is read as bytes.
        const raw = new Uint8Array(await request.arrayBuffer());
        if (raw.length > maxBody) throw new BadRequest("The request body is too large.", 413);
        return respond(200, await serviceOf(parts[2]).creemWebhook(parts[2], raw, request.headers.get("creem-signature")));
      }
      if (parts[0] === "webhooks") return respond(501, { error: { code: "not_built", message: NOT_BUILT } });

      if (post && path === "/search") {
        const body = await readJson(request);
        // A search for a company runs where that company lives, so a demo company never spends real requests.
        const service = typeof body.company_id === "string" ? serviceOf(body.company_id) : primary;
        return respond(200, await service.search(body));
      }

      if (parts[0] === "companies" && parts.length === 1) {
        if (get) {
          const companies = services.flatMap((service) =>
            service.store.listCompanies().map((company) => ({ company_id: company.company_id, name: company.name, mode: company.mode, currency: company.currency, created_at: company.created_at })),
          );
          return respond(200, { companies });
        }
        if (post) {
          const { company, created } = await primary.onboard(await readJson(request));
          return respond(created ? 201 : 200, { company_id: company.company_id, created, snapshot: primary.snapshot(company.company_id) });
        }
      }

      if (parts[0] === "companies" && parts[1]) {
        const id = parts[1];
        const service = serviceOf(id);
        const rest = parts.slice(2).join("/");
        const snapshot = () => service.snapshot(id);

        if (get && rest === "") return respond(200, service.snapshot(id, dateOf(url.searchParams.get("at"), "at")));
        if (post && rest === "settings") {
          service.updateSettings(id, await readJson(request));
          return respond(200, snapshot());
        }
        if (post && rest === "tick") {
          const body = await readJson(request);
          const jobs = Array.isArray(body.jobs) ? body.jobs.filter((job): job is JobName => (JOBS as readonly unknown[]).includes(job) && job !== "backfill") : undefined;
          const run = service.tick(id, jobs && jobs.length > 0 ? jobs : undefined);
          if (body.wait === false) {
            run.catch(() => undefined);
            return respond(202, { started: true, snapshot: snapshot() });
          }
          return respond(200, { tick: await run, snapshot: snapshot() });
        }
        if (get && rest === "timeline") return respond(200, service.timeline(id, dateOf(url.searchParams.get("from"), "from"), dateOf(url.searchParams.get("to"), "to")));
        if (get && rest === "sales") return respond(200, service.sales(id, dateOf(url.searchParams.get("from"), "from"), dateOf(url.searchParams.get("to"), "to")));
        if (get && rest === "impact") return respond(200, service.impact(id, Number(url.searchParams.get("window_days")) || 7));
        if (post && rest === "backfill") {
          const body = await readJson(request);
          const run = service.backfill(id, { ...(typeof body.months === "number" ? { months: body.months } : {}), ...(typeof body.points === "number" ? { points: body.points } : {}) });
          if (body.wait === false) {
            run.catch(() => undefined);
            return respond(202, { started: true });
          }
          return respond(200, await run);
        }
        if (get && rest === "proposals") return respond(200, { proposals: service.proposals(id) });
        if (post && parts[2] === "proposals" && parts[3] && (parts[4] === "approve" || parts[4] === "reject" || parts[4] === "revert") && parts.length === 5) {
          const proposal = await service.decide(id, parts[3], parts[4]);
          return respond(200, { proposal, snapshot: snapshot() });
        }
        if (post && rest === "pricing/evaluate") {
          const outcome = await service.evaluate(id);
          return respond(200, { ...outcome, snapshot: snapshot() });
        }
        if (post && rest === "pricing/set") {
          const body = await readJson(request);
          if (typeof body.price !== "number") throw new BadRequest("Send a `price` as a number.", 422);
          const proposal = await service.setPrice(id, body.price, typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : undefined);
          return respond(200, { proposal, snapshot: snapshot() });
        }
        if (get && rest === "plan") return respond(200, { plan: await service.refreshPlan(id) });
        if (post && rest === "plan/subscribe") return respond(200, { plan: await service.subscribe(id), snapshot: snapshot() });
        if (post && rest === "plan/refresh") return respond(200, { plan: await service.refreshPlan(id), snapshot: snapshot() });
        if (post && rest === "monitors") return respond(200, { ...(await service.monitors(id, (await readJson(request)).action)), snapshot: snapshot() });
        if (post && rest === "topics") {
          await service.topics(id, await readJson(request));
          return respond(200, snapshot());
        }
        if (get && rest === "signals") {
          const query = url.searchParams;
          return respond(
            200,
            service.signals(id, {
              ...(query.get("topic") ? { topic_id: query.get("topic")! } : {}),
              ...(query.get("area") ? { area: query.get("area")! } : {}),
              ...(query.get("since") ? { since: dateOf(query.get("since"), "since")!.toISOString() } : {}),
              ...(Number(query.get("limit")) > 0 ? { limit: Number(query.get("limit")) } : {}),
            }),
          );
        }
        if (get && rest === "precedents") {
          return respond(200, service.precedents(id, { topic_id: url.searchParams.get("topic"), area: url.searchParams.get("area"), window_days: Number(url.searchParams.get("window_days")) || 14 }));
        }
        if (post && rest === "competitors") {
          service.competitors(id, await readJson(request));
          return respond(200, snapshot());
        }
        if (get && rest === "memory") {
          const limit = Number(url.searchParams.get("limit"));
          const records = service.memory(id, {
            ...(url.searchParams.get("kind") ? { kinds: url.searchParams.get("kind")!.split(",").map((kind) => kind.trim()) } : {}),
            ...(url.searchParams.get("since") ? { since: dateOf(url.searchParams.get("since"), "since")!.toISOString() } : {}),
            ...(url.searchParams.get("until") ? { until: dateOf(url.searchParams.get("until"), "until")!.toISOString() } : {}),
            ...(limit > 0 ? { limit } : {}),
          });
          return respond(200, { schema_version: "operate-memory/v1", company_id: id, records });
        }
        if (post && rest === "memory") return respond(201, { record: service.addNote(id, await readJson(request)) });
        if (post && rest === "ask") return respond(200, await service.ask(id, await readJson(request)));
        // An unknown company is said so before an unknown route under it.
        service.company(id);
      }
      return respond(404, { error: { code: "not_found", message: "No such route. GET /health lists nothing more; the routes are in docs/OPERATE.md." } });
    } catch (error) {
      const { status, error: described } = describe(error);
      return respond(status, { error: described });
    }
  };
}

/** Serves a Request -> Response handler over node:http. */
export function listen(handler: (request: Request) => Promise<Response>, at: { port: number; host: string }): Server {
  const server = createServer((req, res) => {
    void (async () => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const request = new Request(`http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`, {
        method: req.method ?? "GET",
        headers,
        ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: "half" } : {}),
      } as RequestInit);
      const response = await handler(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (!response.body) return void res.end();
      const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
      res.on("close", () => body.destroy());
      body.pipe(res);
    })().catch((error: unknown) => {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "internal", message: error instanceof Error ? error.message : String(error) } }));
    });
  });
  return server.listen(at.port, at.host);
}

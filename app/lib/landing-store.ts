import { randomUUID } from "crypto";
import { mkdir, readFile, readdir, rename, stat, writeFile } from "fs/promises";
import { join } from "path";
import type { CreemFeature, CreemResult, DesignBrief, FeedEvent, LandingContent, LandingMode, LovableHandoff, OperateHandoff } from "@/app/types";

export interface StoredLanding {
  id: string;
  content: LandingContent;
  // Landings saved before the founder dashboard also hold a claim token here: never render it.
  creem: Pick<CreemResult, "store_id" | "tiers">;
  mode?: LandingMode;
  lovable?: LovableHandoff; // absent on landings saved before the Lovable step
  html?: string; // Claude-generated site
  siteError?: string; // why there is no html
  operate?: OperateHandoff; // post-launch backend handoff; secrets are never stored here
  createdAt: number;
}

/** Server only: never send this to a page a visitor can open. */
export interface LandingSecrets {
  apiKey: string;
  claimToken: string;
  expiresAt: string;
  founderKeyHash: string;
  webhook: { id: string; secret: string } | null;
  features: CreemFeature[];
  discountCode?: string;
}

export interface LovableBuild {
  status:
    | "not_started" | "not_connected" | "unknown" | "building" | "ready"
    | "needs_help" | "publishing" | "published" | "failed";
  projectId?: string;
  messageId?: string;
  editorUrl?: string;
  previewUrl?: string | null;
  screenshotUrl?: string;
  publishedUrl?: string;
  problems?: string[];
  error?: string;
  credits?: number;
  startedAt?: number;
  seconds?: number;
}

// Persist to disk so landings survive dev recompiles/restarts and are shared
// between the API route and the page (which run in separate module graphs).
const DATA_DIR = join(process.cwd(), ".landings");

type Kind = "" | "secrets" | "events" | "accounts" | "builds";

// Guard against path traversal via the [id] route param.
const validId = (id: string) => /^[a-zA-Z0-9-]+$/.test(id);

async function read<T>(kind: Kind, id: string): Promise<T | undefined> {
  if (!validId(id)) return undefined;
  try {
    return JSON.parse(await readFile(join(DATA_DIR, kind, `${id}.json`), "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

async function write(kind: Kind, id: string, value: unknown): Promise<void> {
  if (!validId(id)) throw new Error("Invalid landing id");
  const dir = join(DATA_DIR, kind);
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${id}.${randomUUID()}.tmp`);
  await writeFile(tmp, JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
  await rename(tmp, join(dir, `${id}.json`));
}

export const newLandingId = () => randomUUID();
export const saveLanding = (landing: Omit<StoredLanding, "createdAt">) =>
  write("", landing.id, { ...landing, createdAt: Date.now() });
export const getLanding = (id: string) => read<StoredLanding>("", id);
export const saveSecrets = (id: string, secrets: LandingSecrets) => write("secrets", id, secrets);
export const getSecrets = (id: string) => read<LandingSecrets>("secrets", id);
export const saveEvents = (id: string, events: FeedEvent[]) => write("events", id, events);
export const getEvents = async (id: string) => (await read<FeedEvent[]>("events", id)) ?? [];

export const getBuild = (id: string) => read<LovableBuild>("builds", id);
export const saveBuild = (id: string, build: LovableBuild) => write("builds", id, build);
export const getAccount = <T>(name: string) => read<T>("accounts", name);
export const saveAccount = (name: string, value: unknown) => write("accounts", name, value);

/** Design briefs of the newest landings, newest first. */
export async function recentBriefs(limit = 5): Promise<DesignBrief[]> {
  let names: string[];
  try {
    names = (await readdir(DATA_DIR)).filter((name) => /^[a-zA-Z0-9-]+\.json$/.test(name));
  } catch {
    return [];
  }
  const files = await Promise.all(
    names.map(async (name) => ({ id: name.slice(0, -5), time: (await stat(join(DATA_DIR, name))).mtimeMs })),
  );
  files.sort((a, b) => b.time - a.time);
  const briefs: DesignBrief[] = [];
  for (const { id } of files) {
    if (briefs.length === limit) break;
    const brief = await getLanding(id).then((l) => l?.lovable?.brief, () => null);
    if (brief?.tokens) briefs.push(brief);
  }
  return briefs;
}

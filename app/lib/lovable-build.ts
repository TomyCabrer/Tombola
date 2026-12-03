import { getBuild, getLanding, saveBuild, type LovableBuild } from "@/app/lib/landing-store";
import { LovableNotConnected, lovableTool } from "@/app/lib/lovable-mcp";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

interface Workspaces {
  workspaces: Array<{ id: string; name: string }>;
}

async function workspaceId(): Promise<string> {
  if (process.env.LOVABLE_WORKSPACE_ID) return process.env.LOVABLE_WORKSPACE_ID;
  const { workspaces } = await lovableTool<Workspaces>("list_workspaces", {});
  if (workspaces.length !== 1) throw new Error("Set LOVABLE_WORKSPACE_ID: the account has several workspaces");
  return workspaces[0].id;
}

// One Lovable action per landing at a time: a double click must not build or publish twice.
const running = new Map<string, Promise<LovableBuild>>();

function once(id: string, work: () => Promise<LovableBuild>): Promise<LovableBuild> {
  const next = (running.get(id) ?? Promise.resolve()).then(work, work);
  running.set(id, next);
  next.finally(() => running.get(id) === next && running.delete(id)).catch(() => undefined);
  return next;
}

async function save(id: string, build: LovableBuild): Promise<LovableBuild> {
  await saveBuild(id, build);
  return build;
}

/** Starts the Lovable build. Spends credits, so it never repeats one that may have started. */
export function startBuild(id: string, retry = false): Promise<LovableBuild> {
  return once(id, async () => {
    const current = await getBuild(id);
    if (current?.projectId || (current?.status === "unknown" && !retry)) return current;
    const prompt = (await getLanding(id))?.lovable?.prompt;
    if (!prompt) return save(id, { status: "failed", error: "This page has no Lovable prompt" });

    let workspace: string;
    try {
      workspace = await workspaceId();
    } catch (err) {
      const status = err instanceof LovableNotConnected ? "not_connected" : "failed";
      return save(id, { status, error: message(err) });
    }
    // Saved first: if the app stops mid-call, the build is "unknown", not startable again by accident.
    await saveBuild(id, { status: "unknown", error: "Lovable was asked to build but has not confirmed" });
    try {
      const created = await lovableTool<Record<string, string | undefined>>("create_project", {
        workspace_id: workspace,
        initial_message: prompt,
        wait: false,
      }, 120_000);
      const projectId = created.projectId ?? created.id;
      if (!projectId) throw new Error(created.error ?? "Lovable returned no project");
      return save(id, {
        status: "building",
        projectId,
        messageId: created.message_id,
        editorUrl: created.editor_url ?? `https://lovable.dev/projects/${projectId}`,
        previewUrl: created.preview_url,
        startedAt: Date.now(),
      });
    } catch (err) {
      return save(id, { status: "unknown", error: message(err) });
    }
  });
}

interface Project {
  preview_url?: string | null;
  published_url?: string | null;
  is_published?: boolean;
  latest_screenshot_url?: string | null;
  project?: { agentFinished?: boolean; screenshotUrl?: string | null };
}

interface Turn {
  status?: string;
  error?: string | null;
  awaiting_input?: unknown;
  cost_credits?: number | null;
}

async function found(projectId: string, query: string): Promise<boolean> {
  const { data } = await lovableTool<{ data?: Array<{ path?: string }> }>("grep_files", { project_id: projectId, query, limit: 50 });
  // Lovable's own notes mention these too; only code counts.
  return Boolean(data?.some(({ path }) => path && !/\.(md|mdx|txt)$/i.test(path)));
}

/** Every plan must be buyable through Creem before the site can be published. */
async function checkSite(id: string, projectId: string): Promise<string[]> {
  const landing = await getLanding(id);
  if (!landing) return ["The landing is missing"];
  const problems: string[] = [];
  for (const tier of landing.creem.tiers) {
    if (!(await found(projectId, tier.product_id))) problems.push(`No Creem payment link for ${tier.tier_name}`);
  }
  if (!(await found(projectId, "creem.io/embed.js"))) problems.push("The Creem pop-up script is missing");
  for (const other of ["@stripe/", "@paddle/"]) {
    if (await found(projectId, other)) problems.push(`Another payment provider was added (${other})`);
  }
  return problems;
}

export function refreshBuild(id: string): Promise<LovableBuild> {
  return once(id, async () => {
    const build = await getBuild(id);
    if (!build) return { status: "not_started" };
    const { projectId } = build;
    if (!projectId || (build.status === "ready" && build.screenshotUrl) || build.status === "published") return build;
    try {
      const project = await lovableTool<Project>("get_project", { project_id: projectId });
      const next: LovableBuild = { ...build, previewUrl: project.preview_url ?? build.previewUrl, error: undefined };
      next.screenshotUrl = project.latest_screenshot_url ?? project.project?.screenshotUrl ?? build.screenshotUrl;

      if (build.status === "publishing") {
        const url = project.published_url ?? build.publishedUrl;
        const live = project.is_published && url
          ? await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) }).then((r) => r.ok, () => false)
          : false;
        return save(id, live ? { ...next, status: "published", publishedUrl: url ?? undefined } : next);
      }

      const turn = build.messageId
        ? await lovableTool<Turn>("get_message", { project_id: projectId, message_id: build.messageId })
        : undefined;
      if (turn?.cost_credits != null) next.credits = turn.cost_credits;
      if (turn?.awaiting_input) return save(id, { ...next, status: "needs_help", error: "Lovable is waiting for an answer" });
      if (turn?.error || /fail|error|stop|cancel/i.test(turn?.status ?? "")) {
        return save(id, { ...next, status: "needs_help", error: turn?.error ?? `Lovable stopped: ${turn?.status}` });
      }
      const done = project.project?.agentFinished === true || /^(completed|complete|done)$/i.test(turn?.status ?? "");
      if (!done) return save(id, { ...next, status: "building" });

      const problems = await checkSite(id, projectId);
      return save(id, {
        ...next,
        status: problems.length ? "needs_help" : "ready",
        problems,
        seconds: build.seconds ?? (build.startedAt ? Math.round((Date.now() - build.startedAt) / 1000) : undefined),
      });
    } catch (err) {
      // A failed check says nothing about the build itself.
      return { ...build, error: message(err) };
    }
  });
}

/** Only when the founder presses Publish, and only for a site that passed its checks. */
export function publishBuild(id: string): Promise<LovableBuild> {
  return once(id, async () => {
    const build = await getBuild(id);
    if (!build?.projectId || build.status !== "ready") throw new Error("The site is not ready to publish");
    // The founder may have edited it in Lovable since it was checked.
    const problems = await checkSite(id, build.projectId);
    if (problems.length) return save(id, { ...build, status: "needs_help", problems });
    const { url } = await lovableTool<{ url?: string }>("deploy_project", { project_id: build.projectId }, 120_000);
    return save(id, { ...build, status: "publishing", publishedUrl: url, error: undefined });
  });
}

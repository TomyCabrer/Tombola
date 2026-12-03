"use client";

import { useCallback, useEffect, useState } from "react";
import type { LovableBuild } from "@/app/lib/landing-store";

const STATUS: Record<LovableBuild["status"], string> = {
  not_started: "Not started",
  not_connected: "Lovable is not connected on this computer",
  unknown: "Lovable did not confirm the build",
  building: "Lovable is building your site",
  ready: "Ready. Check how it looks, then publish",
  needs_help: "Needs a fix in Lovable",
  publishing: "Publishing",
  published: "Live",
  failed: "Could not start",
};

export function SiteStep({ id }: { id: string }) {
  const [build, setBuild] = useState<LovableBuild | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const status = build?.status;
  const polling = !status || status === "building" || status === "publishing" || status === "needs_help";

  const refresh = useCallback(async () => {
    const res = await fetch(`/founder/${id}/build`);
    if (!res.ok) throw new Error(String(res.status));
    return (await res.json()) as LovableBuild;
  }, [id]);

  useEffect(() => {
    if (!polling) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      try {
        const next = await refresh();
        if (!stopped) {
          setBuild(next);
          setError("");
        }
      } catch {
        if (!stopped) setError("The build status couldn't be refreshed. Retrying.");
      }
      if (!stopped) timer = setTimeout(tick, 8000);
    }
    tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [polling, refresh]);

  async function act(action: "start" | "retry" | "publish") {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/founder/${id}/build`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json()) as LovableBuild & { error?: string };
      if (!res.ok) throw new Error(data.error || "That didn't work. Try again.");
      setBuild(data);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "That didn't work. Try again.");
    }
    setBusy(false);
  }

  return (
    <div className="fd-step" aria-live="polite">
      <p className="fd-note">{status ? STATUS[status] : "Checking…"}</p>
      {build?.problems?.map((problem) => (
        <p key={problem} className="fd-note fd-bad">{problem}</p>
      ))}
      {(error || build?.error) && <p className="fd-note fd-bad">{error || build?.error}</p>}
      {build?.screenshotUrl && (
        // Lovable chooses the screenshot host, so Next's image allowlist cannot know it ahead of time.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={build.screenshotUrl} alt="First screen of your new site" referrerPolicy="no-referrer" className="fd-site-screenshot" />
      )}
      <div className="fd-actions">
        {status === "not_connected" && (
          <a href="/lovable/connect" target="_blank" rel="noopener noreferrer" className="fd-link">Connect Lovable</a>
        )}
        {(status === "not_started" || status === "not_connected" || status === "failed") && (
          <button type="button" onClick={() => act("start")} disabled={busy} className="fd-btn fd-btn-primary">
            {busy ? "Starting…" : "Build my site"}
          </button>
        )}
        {status === "unknown" && (
          <>
            <a href="https://lovable.dev/dashboard" target="_blank" rel="noopener noreferrer" className="fd-link">
              Check Lovable first
            </a>
            <button type="button" onClick={() => act("retry")} disabled={busy} className="fd-btn fd-btn-primary">
              {busy ? "Starting…" : "No project there: build again"}
            </button>
          </>
        )}
        {build?.previewUrl && (
          <a href={build.previewUrl} target="_blank" rel="noopener noreferrer" className="fd-link">
            Preview (Lovable login) <span aria-hidden="true">↗</span>
          </a>
        )}
        {build?.editorUrl && (
          <a href={build.editorUrl} target="_blank" rel="noopener noreferrer" className="fd-link">
            Edit in Lovable <span aria-hidden="true">↗</span>
          </a>
        )}
        {status === "ready" && (
          <button type="button" onClick={() => act("publish")} disabled={busy} className="fd-btn fd-btn-primary">
            {busy ? "Publishing…" : "Publish my site"}
          </button>
        )}
        {status === "published" && build?.publishedUrl && (
          <a href={build.publishedUrl} target="_blank" rel="noopener noreferrer" className="fd-btn fd-btn-primary">
            Open my live site <span aria-hidden="true">↗</span>
          </a>
        )}
      </div>
    </div>
  );
}

export function CreemStep({ token }: { token: string }) {
  const [note, setNote] = useState("");

  async function connect() {
    // Opened first: browsers block pop-ups that don't come straight from a click.
    const popup = window.open("https://creem.io/claim", "creem", "popup,width=520,height=760");
    let message: string;
    try {
      await navigator.clipboard.writeText(token);
      message = "Your token is copied. Sign up or log in, then paste it in the Creem window.";
    } catch {
      message = "Copy the token below and paste it in the Creem window.";
    }
    if (!popup) message = `${message} Your browser blocked the window; allow pop-ups and press again.`;
    setNote(message);
  }

  return (
    <div className="fd-step">
      <div className="fd-actions">
        <button type="button" onClick={connect} className="fd-btn fd-btn-primary">Connect my Creem account</button>
        <a href="https://creem.io/dashboard" target="_blank" rel="noopener noreferrer" className="fd-link">
          Connected already? Open my Creem dashboard <span aria-hidden="true">↗</span>
        </a>
      </div>
      {note && <p role="status" className="fd-note">{note}</p>}
      <details className="fd-details">
        <summary>Show token</summary>
        <p className="fd-note">Whoever has this token can take the store. Don&apos;t share it.</p>
        <code className="fd-code">{token}</code>
      </details>
    </div>
  );
}

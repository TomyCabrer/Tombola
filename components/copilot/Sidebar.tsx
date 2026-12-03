import Link from "next/link";
import { BrainGlyph } from "./BrainGlyph";
import styles from "./copilot.module.css";
import { CloseIcon, PlusIcon } from "./icons";
import { TONE, idx } from "./tone";
import type { ProfileField, ProfileKey } from "./types";

export interface SessionItem {
  id: string;
  title: string;
  meta: string;
  example: boolean;
}

interface SidebarProps {
  sessions: SessionItem[];
  activeId: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  profile: ProfileField[];
  asking: ProfileKey | null;
  working: boolean;
  /** Narrow screens: the sidebar is a drawer. */
  open: boolean;
  onClose: () => void;
}

export function Sidebar({ sessions, activeId, onSelect, onNew, profile, asking, working, open, onClose }: SidebarProps) {
  const recent = sessions.filter((s) => !s.example);
  const examples = sessions.filter((s) => s.example);

  return (
    <aside className={styles.sidebar} data-open={open} aria-label="Ideas">
      <div className={styles.sideTop}>
        <Link href="/" className={styles.wordmark} title="Back to the intro">
          <BrainGlyph cols={9} rows={4} fontPx={5} working={working} color={working ? TONE.signal : TONE.idle} />
          tombola
        </Link>
        <button type="button" className={styles.drawerClose} onClick={onClose}>
          <CloseIcon />
          <span className="sr-only">Close the sidebar</span>
        </button>
      </div>

      <button type="button" className={styles.newIdea} onClick={onNew}>
        <PlusIcon size={14} />
        New idea
      </button>

      <nav className={styles.caseList} aria-label="Your ideas">
        <div className={styles.label}>Recent</div>
        {recent.length === 0 && <div className={styles.caseListEmpty}>Your ideas will show up here.</div>}
        {recent.map((s) => (
          <CaseItem key={s.id} item={s} active={s.id === activeId} onSelect={onSelect} />
        ))}
        {examples.length > 0 && <div className={styles.label}>Examples</div>}
        {examples.map((s) => (
          <CaseItem key={s.id} item={s} active={s.id === activeId} onSelect={onSelect} />
        ))}
      </nav>

      <Profile profile={profile} asking={asking} />
    </aside>
  );
}

function CaseItem({ item, active, onSelect }: { item: SessionItem; active: boolean; onSelect: (id: string) => void }) {
  return (
    <button
      type="button"
      className={styles.caseItem}
      data-active={active || undefined}
      aria-current={active ? "page" : undefined}
      onClick={() => onSelect(item.id)}
    >
      <span className={styles.caseQ}>{item.title}</span>
      <span className={styles.caseMeta}>{item.meta}</span>
    </button>
  );
}

/** The facts block A collects (eight buckets, as the server sends them), as a numbered spec list. */
function Profile({ profile, asking }: { profile: ProfileField[]; asking: ProfileKey | null }) {
  const done = profile.filter((f) => f.value !== null).length;
  const stateOf = (f: ProfileField) => (f.key === asking ? "asking" : f.value !== null ? "done" : "missing");

  return (
    <section className={styles.profile} aria-label="Idea profile">
      <div className={styles.profileHead}>
        <span className={styles.label}>Idea profile</span>
        <span className={styles.profileCount}>
          {idx(done)}/{idx(profile.length)}
        </span>
      </div>
      <div className={styles.segments} aria-hidden="true">
        {profile.map((f) => (
          <span key={f.key} data-state={stateOf(f)} />
        ))}
      </div>
      <ol className={styles.profileList}>
        {profile.map((f, i) => {
          const state = stateOf(f);
          return (
            <li key={f.key} className={styles.profileRow} data-state={state} title={f.value ?? undefined}>
              <span className={styles.profileIdx}>{idx(i + 1)}</span>
              <span className={styles.profileLabel}>{f.label}</span>
              <span className={styles.profileState}>
                {state === "asking" ? "Asking" : state === "missing" ? "—" : ""}
                {state === "missing" && <span className="sr-only">not yet known</span>}
              </span>
              {f.value !== null && <span className={styles.profileValue}>{f.value}</span>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

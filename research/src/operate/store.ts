import { appendFileSync, chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Company, NewRecord, RecordKind, RecordOf, Secrets, TimelineRecord } from "./contracts";

/**
 * Where a company's state lives: one folder per company with
 *
 *   company.json     who it is, what is watched, the settings
 *   secrets.json     the Creem key and webhook secrets; never leaves this module's callers
 *   timeline.jsonl   one append-only log of everything that happened
 *
 * The log is both the agents' shared memory and the time machine: the state at
 * a past moment is the log up to that moment. Records are kept in memory and
 * appended to disk as they come; one Node process owns a folder.
 */

export interface RecordFilter {
  kinds?: RecordKind[];
  /** Only records true at or before this moment. */
  until?: string;
  /** Only records true after this moment. */
  since?: string;
}

export class OperateStore {
  private readonly companies = new Map<string, Company>();
  private readonly secrets = new Map<string, Secrets>();
  private readonly timelines = new Map<string, TimelineRecord[]>();
  private readonly keys = new Map<string, Set<string>>();
  private readonly unsorted = new Set<string>();
  private sequence = 0;

  /**
   * @param dir Where companies are kept. null: in memory only, which is what demo mode and the tests use.
   */
  constructor(
    private readonly dir: string | null,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (dir) this.load(dir);
  }

  private load(dir: string): void {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      try {
        const company = JSON.parse(readFileSync(join(dir, name, "company.json"), "utf8")) as Company;
        if (company?.schema_version !== "operate-company/v1" || company.company_id !== name) continue;
        this.companies.set(name, company);
        try {
          this.secrets.set(name, JSON.parse(readFileSync(join(dir, name, "secrets.json"), "utf8")) as Secrets);
        } catch {
          // No secrets saved for this company.
        }
        const records: TimelineRecord[] = [];
        const keys = new Set<string>();
        let lines: string[] = [];
        try {
          lines = readFileSync(join(dir, name, "timeline.jsonl"), "utf8").split("\n");
        } catch {
          // A company without a log yet.
        }
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const record = JSON.parse(line) as TimelineRecord;
            records.push(record);
            if (record.dedupe_key) keys.add(record.dedupe_key);
          } catch {
            // A line cut off by a crash: skip it.
          }
        }
        this.timelines.set(name, records);
        this.keys.set(name, keys);
        this.unsorted.add(name);
      } catch {
        // Not a company folder.
      }
    }
  }

  private folder(companyId: string): string | null {
    if (!this.dir) return null;
    const folder = join(this.dir, companyId);
    mkdirSync(folder, { recursive: true });
    return folder;
  }

  listCompanies(): Company[] {
    return [...this.companies.values()].sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  getCompany(companyId: string): Company | undefined {
    return this.companies.get(companyId);
  }

  saveCompany(company: Company): void {
    this.companies.set(company.company_id, company);
    if (!this.timelines.has(company.company_id)) {
      this.timelines.set(company.company_id, []);
      this.keys.set(company.company_id, new Set());
    }
    const folder = this.folder(company.company_id);
    if (!folder) return;
    // Written whole and swapped in, so a crash never leaves half a file.
    const target = join(folder, "company.json");
    writeFileSync(`${target}.tmp`, JSON.stringify(company, null, 2));
    renameSync(`${target}.tmp`, target);
  }

  getSecrets(companyId: string): Secrets {
    return this.secrets.get(companyId) ?? {};
  }

  saveSecrets(companyId: string, secrets: Secrets): void {
    this.secrets.set(companyId, secrets);
    const folder = this.folder(companyId);
    if (!folder) return;
    const target = join(folder, "secrets.json");
    writeFileSync(target, JSON.stringify(secrets, null, 2), { mode: 0o600 });
    chmodSync(target, 0o600);
  }

  /** Adds a record to the company's log. Returns null when a record with the same `dedupe_key` is already there. */
  append<K extends RecordKind>(companyId: string, record: Extract<NewRecord, { kind: K }>): RecordOf<K> | null {
    const records = this.timelines.get(companyId);
    const keys = this.keys.get(companyId);
    if (!records || !keys) throw new Error(`No company ${companyId}.`);
    if (record.dedupe_key) {
      if (keys.has(record.dedupe_key)) return null;
      keys.add(record.dedupe_key);
    }
    const stored = {
      ...record,
      id: `rec_${this.now().getTime().toString(36)}_${(++this.sequence).toString(36)}`,
      recorded_at: record.recorded_at ?? this.now().toISOString(),
    } as unknown as RecordOf<K>;
    const last = records.at(-1);
    if (last && last.at > stored.at) this.unsorted.add(companyId);
    records.push(stored);
    const folder = this.folder(companyId);
    if (folder) appendFileSync(join(folder, "timeline.jsonl"), `${JSON.stringify(stored)}\n`);
    return stored;
  }

  /** True when a record with this `dedupe_key` is already in the company's log. */
  has(companyId: string, dedupeKey: string): boolean {
    return this.keys.get(companyId)?.has(dedupeKey) ?? false;
  }

  /** The company's records in the order they were true, oldest first. */
  records(companyId: string, filter: RecordFilter = {}): TimelineRecord[] {
    const records = this.timelines.get(companyId) ?? [];
    if (this.unsorted.delete(companyId)) {
      // Stable, so records of the same moment stay in the order they were written.
      records.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    }
    const { kinds, until, since } = filter;
    if (!kinds && !until && !since) return records;
    return records.filter((record) => (!kinds || kinds.includes(record.kind)) && (!until || record.at <= until) && (!since || record.at > since));
  }

  /** The records of one kind, typed. */
  of<K extends RecordKind>(companyId: string, kind: K, filter: Omit<RecordFilter, "kinds"> = {}): Array<RecordOf<K>> {
    return this.records(companyId, { ...filter, kinds: [kind] }) as Array<RecordOf<K>>;
  }
}

/** The records of one kind out of a list, typed. */
export function ofKind<K extends RecordKind>(records: TimelineRecord[], kind: K): Array<RecordOf<K>> {
  return records.filter((record) => record.kind === kind) as Array<RecordOf<K>>;
}

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Job, JobStatus, PostContent, Target } from "./types.js";

/**
 * Tiny persistent job store backed by a JSON file (atomic writes).
 * Good enough for a personal scheduler with hundreds/thousands of posts and
 * zero native dependencies. Mount DATA_DIR on a persistent volume when deployed.
 */
export class JobStore {
  private jobs = new Map<string, Job>();
  private readonly file: string;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, "jobs.json");
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.file)) return;
    const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as { jobs: Job[] };
    for (const j of raw.jobs ?? []) this.jobs.set(j.id, j);
  }

  private save(): void {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, jobs: [...this.jobs.values()] }, null, 2));
    fs.renameSync(tmp, this.file);
  }

  create(target: Target, content: PostContent, runAt: Date, groupId: string): Job {
    const now = new Date().toISOString();
    const job: Job = {
      id: randomUUID().slice(0, 8),
      groupId,
      target,
      content,
      runAt: runAt.toISOString(),
      status: "scheduled",
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(job.id, job);
    this.save();
    return job;
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  update(id: string, patch: Partial<Job>): Job {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Job ${id} nicht gefunden`);
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    this.save();
    return job;
  }

  list(filter?: { status?: JobStatus; target?: Target }): Job[] {
    return [...this.jobs.values()]
      .filter((j) => !filter?.status || j.status === filter.status)
      .filter((j) => !filter?.target || j.target === filter.target)
      .sort((a, b) => a.runAt.localeCompare(b.runAt));
  }

  due(now = new Date()): Job[] {
    const iso = now.toISOString();
    return this.list({ status: "scheduled" }).filter((j) => j.runAt <= iso);
  }

  /**
   * Jobs left in "running" after a crash/restart. We never re-run them
   * automatically, because the post may already be live (no double posts).
   */
  recoverInterrupted(): Job[] {
    const stuck = this.list({ status: "running" });
    for (const j of stuck) {
      this.update(j.id, {
        status: "failed",
        lastError: "Server wurde während der Veröffentlichung neu gestartet. Bitte auf der Plattform prüfen und ggf. neu planen.",
      });
    }
    return stuck;
  }
}

import { config } from "./config.js";
import { publish } from "./publisher.js";
import type { JobStore } from "./store.js";

const log = (...a: unknown[]) => console.error("[scheduler]", ...a);

/**
 * Polls the job store and publishes due posts. Instagram has no native
 * scheduling in its API, so this process must keep running (deploy it as a
 * long-running service with a persistent DATA_DIR).
 */
export class Scheduler {
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly store: JobStore) {}

  start(): void {
    const stuck = this.store.recoverInterrupted();
    if (stuck.length) log(`${stuck.length} unterbrochene Jobs als fehlgeschlagen markiert`);
    this.timer = setInterval(() => void this.tick(), config.schedulerIntervalSec * 1000);
    this.timer.unref?.();
    void this.tick();
    log(`gestartet (Intervall ${config.schedulerIntervalSec}s, Daten: ${config.dataDir})`);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const job of this.store.due()) {
        // Re-check: job may have been cancelled meanwhile.
        if (this.store.get(job.id)?.status !== "scheduled") continue;
        const attempts = job.attempts + 1;
        this.store.update(job.id, { status: "running", attempts });
        try {
          log(`veröffentliche ${job.id} (${job.target})`);
          const result = await publish(job.target, job.content);
          this.store.update(job.id, { status: "published", result, lastError: undefined });
          log(`✓ ${job.id} veröffentlicht`, result.url ?? result.id ?? "");
        } catch (err) {
          const msg = (err as Error).message;
          if (attempts < config.maxAttempts) {
            const retryAt = new Date(Date.now() + 5 * 60_000 * attempts);
            this.store.update(job.id, { status: "scheduled", runAt: retryAt.toISOString(), lastError: msg });
            log(`✗ ${job.id} fehlgeschlagen (Versuch ${attempts}), neuer Versuch ${retryAt.toISOString()}: ${msg}`);
          } else {
            this.store.update(job.id, { status: "failed", lastError: msg });
            log(`✗ ${job.id} endgültig fehlgeschlagen: ${msg}`);
          }
        }
      }
    } finally {
      this.busy = false;
    }
  }
}

import { createHmac, randomUUID } from "node:crypto";

/**
 * Railway-side HMAC-signed POS bug report sender + offline retry queue (Slice 3).
 *
 * SECURITY INVARIANTS:
 *  - Signing secret lives ONLY on the Railway server (`HUB_POS_BUG_HMAC_SECRET`),
 *    NEVER in the public iPad JavaScript bundle (`NEXT_PUBLIC_*`).
 *  - Payloads carry `clientId` ONLY — any student names are stripped before signing/sending.
 *  - If `basement` / `cloudflared` is temporarily unreachable, reports stay in an in-memory
 *    bounded retry queue and flush automatically on the next request or timer tick.
 */
export interface PosBugOutgoingPayload {
  reportId: string;
  screen: string;
  summary: string;
  severity: "low" | "normal" | "high";
  reportedBy: string;
  clientId?: string;
  errorCode?: string;
}

export interface QueuedBugReport {
  payload: PosBugOutgoingPayload;
  attempts: number;
  enqueuedAtMs: number;
}

const MAX_QUEUE_SIZE = 100;
const MAX_ATTEMPTS = 20;

export function signBugPayload(secret: string, timestampSec: string, rawBody: string): string {
  const mac = createHmac("sha256", secret)
    .update(`${timestampSec}.${rawBody}`, "utf8")
    .digest("hex");
  return `sha256=${mac}`;
}

export function sanitizeBugInput(raw: Record<string, unknown>): PosBugOutgoingPayload {
  const screen = String(raw.screen ?? "unknown").trim().slice(0, 120) || "unknown";
  const summary = String(raw.summary ?? "").trim().slice(0, 1000);
  if (!summary) {
    throw new Error("summary is required");
  }
  const sevRaw = String(raw.severity ?? "normal").toLowerCase();
  const severity: "low" | "normal" | "high" =
    sevRaw === "high" || sevRaw === "low" ? sevRaw : "normal";
  const reportedBy = String(raw.reportedBy ?? "teacher").trim().slice(0, 80) || "teacher";
  const rawId = typeof raw.clientId === "string" ? raw.clientId.trim() : "";
  const clientId = /^[A-Za-z0-9_-]{1,64}$/.test(rawId) ? rawId : undefined;
  const errorCode =
    typeof raw.errorCode === "string" && raw.errorCode.trim()
      ? raw.errorCode.trim().slice(0, 80)
      : undefined;
  const reportId =
    typeof raw.reportId === "string" && /^[A-Za-z0-9._-]{4,80}$/.test(raw.reportId.trim())
      ? raw.reportId.trim()
      : `pos-${randomUUID()}`;

  // Intentionally omit any clientName / studentName / email / phone fields.
  return {
    reportId,
    screen,
    summary,
    severity,
    reportedBy,
    ...(clientId ? { clientId } : {}),
    ...(errorCode ? { errorCode } : {}),
  };
}

export class BugHookClient {
  private queue: QueuedBugReport[] = [];

  private readonly getConfig: () => { url: string; secret: string };
  private readonly fetchImpl: typeof fetch;
  private readonly nowMs: () => number;

  constructor(
    getConfig: () => { url: string; secret: string },
    fetchImpl: typeof fetch = fetch,
    nowMs: () => number = () => Date.now()
  ) {
    this.getConfig = getConfig;
    this.fetchImpl = fetchImpl;
    this.nowMs = nowMs;
  }

  getQueueLength(): number {
    return this.queue.length;
  }

  private async deliverOnce(payload: PosBugOutgoingPayload): Promise<boolean> {
    const { url, secret } = this.getConfig();
    if (!url || !secret) {
      throw new Error("HUB_POS_BUG_URL and HUB_POS_BUG_HMAC_SECRET must be set on server");
    }
    const rawBody = JSON.stringify(payload);
    const ts = String(Math.floor(this.nowMs() / 1000));
    const sig = signBugPayload(secret, ts, rawBody);

    const resp = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sealevel-Timestamp": ts,
        "X-Sealevel-Signature": sig,
      },
      body: rawBody,
      signal: AbortSignal.timeout(10_000),
    });
    return resp.ok;
  }

  async submitOrQueue(
    raw: Record<string, unknown>
  ): Promise<{ delivered: boolean; queued: boolean; reportId: string }> {
    const payload = sanitizeBugInput(raw);
    try {
      const ok = await this.deliverOnce(payload);
      if (ok) {
        void this.flushQueue();
        return { delivered: true, queued: false, reportId: payload.reportId };
      }
    } catch {
      // Hub / cloudflared offline -> enqueue below
    }

    if (this.queue.length >= MAX_QUEUE_SIZE) {
      this.queue.shift();
    }
    this.queue.push({ payload, attempts: 1, enqueuedAtMs: this.nowMs() });
    return { delivered: false, queued: true, reportId: payload.reportId };
  }

  async flushQueue(): Promise<{ flushed: number; remaining: number }> {
    if (this.queue.length === 0) return { flushed: 0, remaining: 0 };
    const nextQueue: QueuedBugReport[] = [];
    let flushed = 0;

    for (const item of this.queue) {
      try {
        const ok = await this.deliverOnce(item.payload);
        if (ok) {
          flushed++;
          continue;
        }
      } catch {
        // still offline
      }
      if (item.attempts + 1 < MAX_ATTEMPTS) {
        nextQueue.push({ ...item, attempts: item.attempts + 1 });
      }
    }

    this.queue = nextQueue;
    return { flushed, remaining: this.queue.length };
  }
}

export const defaultBugHookClient = new BugHookClient(() => ({
  url: (process.env.HUB_POS_BUG_URL ?? "").trim(),
  secret: (process.env.HUB_POS_BUG_HMAC_SECRET ?? "").trim(),
}));

"use client";

import { useEffect, useState } from "react";

const OFFLINE_QUEUE_KEY = "sealevel_pos_bug_queue_v1";

interface PendingBrowserReport {
  reportId: string;
  screen: string;
  summary: string;
  severity: "low" | "normal" | "high";
  reportedBy: string;
  clientId?: string;
}

function readOfflineQueue(): PendingBrowserReport[] {
  try {
    const raw = window.localStorage.getItem(OFFLINE_QUEUE_KEY);
    return raw ? (JSON.parse(raw) as PendingBrowserReport[]) : [];
  } catch {
    return [];
  }
}

function writeOfflineQueue(items: PendingBrowserReport[]): void {
  try {
    window.localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(items.slice(-50)));
  } catch {
    // ignore storage quota errors
  }
}

export interface ReportProblemModalProps {
  open: boolean;
  screen: string;
  teacherName?: string;
  /** Client ID ONLY (never pass student name into the report). */
  clientId?: string;
  onClose: () => void;
}

export function ReportProblemModal({
  open,
  screen,
  teacherName,
  clientId,
  onClose,
}: ReportProblemModalProps) {
  const [summary, setSummary] = useState("");
  const [severity, setSeverity] = useState<"low" | "normal" | "high">("normal");
  const [status, setStatus] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Drain browser offline queue automatically when back online or modal opens
  useEffect(() => {
    const drain = async () => {
      const queued = readOfflineQueue();
      if (queued.length === 0) return;
      const remaining: PendingBrowserReport[] = [];
      for (const item of queued) {
        try {
          const resp = await fetch("/api/report-problem", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(item),
          });
          if (!resp.ok) remaining.push(item);
        } catch {
          remaining.push(item);
        }
      }
      writeOfflineQueue(remaining);
    };
    void drain();
    window.addEventListener("online", drain);
    return () => window.removeEventListener("online", drain);
  }, [open]);

  if (!open) return null;

  const handleSubmit = async () => {
    if (!summary.trim() || submitting) return;
    setSubmitting(true);
    setStatus(null);
    const payload: PendingBrowserReport = {
      reportId: `pos-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      screen,
      summary: summary.trim(),
      severity,
      reportedBy: teacherName || "teacher",
      ...(clientId ? { clientId } : {}),
    };

    try {
      const resp = await fetch("/api/report-problem", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        setSummary("");
        setStatus("Reported to studio ops.");
        setTimeout(onClose, 800);
        return;
      }
      throw new Error(`HTTP ${resp.status}`);
    } catch {
      writeOfflineQueue([...readOfflineQueue(), payload]);
      setSummary("");
      setStatus("Saved offline — will retry automatically when reconnected.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div role="dialog" aria-label="Report a Problem" className="modal-backdrop">
      <div className="modal-card">
        <h3>Report a Problem</h3>
        <p>Screen: {screen}{clientId ? ` (Client ID: ${clientId})` : ""}</p>
        <textarea
          rows={4}
          placeholder="Describe what happened (avoid typing student names)..."
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
        <div>
          <label>
            Severity:{" "}
            <select
              value={severity}
              onChange={(e) => setSeverity(e.target.value as "low" | "normal" | "high")}
            >
              <option value="low">Low</option>
              <option value="normal">Normal</option>
              <option value="high">High</option>
            </select>
          </label>
        </div>
        {status && <p>{status}</p>}
        <div>
          <button type="button" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button type="button" onClick={() => void handleSubmit()} disabled={submitting || !summary.trim()}>
            {submitting ? "Sending..." : "Send Report"}
          </button>
        </div>
      </div>
    </div>
  );
}

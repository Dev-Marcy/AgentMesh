import type { RequestHandler } from "express";
import { checkReadiness, type AxlMode, type ReadinessReport } from "@/lib/readiness";

const CACHE_MS = 15_000;

/**
 * The route is public and each run calls Horizon several times, so results are
 * shared briefly to keep callers from exhausting the backend's rate limit.
 */
export function createReadinessHandler(
  check: (axl: AxlMode) => Promise<ReadinessReport> = (axl) => checkReadiness({ axl }),
  now: () => number = Date.now
): RequestHandler {
  const cache = new Map<AxlMode, { startedAt: number; report: Promise<ReadinessReport> }>();

  return async (req, res) => {
    const axl = req.query.axl ?? "off";
    if (axl !== "off" && axl !== "optional" && axl !== "required") {
      res.status(400).json({
        error: "invalid_axl",
        message: "axl must be off, optional, or required",
      });
      return;
    }

    let entry = cache.get(axl);
    if (!entry || now() - entry.startedAt >= CACHE_MS) {
      entry = { startedAt: now(), report: check(axl) };
      cache.set(axl, entry);
    }
    const report = await entry.report;
    res.header("Cache-Control", "no-store");
    res.status(report.ready ? 200 : 503).json(report);
  };
}

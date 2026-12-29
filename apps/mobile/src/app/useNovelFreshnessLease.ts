import { useLayoutEffect } from "react";
import type { Route } from "../lib/nav";
import { setNovelFreshnessActive } from "../lib/sync/autoSync";

/**
 * The whole verified desktop mirror has one visible-read freshness lease.
 * Keeping a boolean dependency avoids cancel/reopen when the user enters a
 * chapter from its shelf, switches chapters or returns to the same shelf.
 * Existing engine gates own foreground, local Wi-Fi, source generation and
 * authorization. A paired source abort releases the old lease rather than
 * retargeting it. The editor still owns its independent local draft workflow.
 */
export function useNovelFreshnessLease(top: Route | null): void {
  const active = top?.key === "novels" ||
    (top?.key === "novel_reader" && Boolean(top.novelProjectId));
  // Release at navigation commit, not a later passive effect; a queued hint
  // cannot start a new read opportunistically in the departed viewer.
  useLayoutEffect(() => {
    if (!active) return;
    setNovelFreshnessActive(true);
    return () => setNovelFreshnessActive(false);
  }, [active]);
}

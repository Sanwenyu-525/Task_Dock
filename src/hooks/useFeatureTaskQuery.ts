import { useEffect, useState } from "react";
import { errorMessage } from "../lib/errors";

export type FeatureTaskQuery<T> =
  | { kind: "loading"; rows: [] }
  | { kind: "ready"; rows: T[] }
  | { kind: "error"; rows: []; message: string };

/** Data stays with a particular effect attempt, not just a project ID that can recur A→B→A. */
export function useFeatureTaskQuery<T>(scope: string, load: () => Promise<T[]>) {
  const [attempt, setAttempt] = useState(0);
  const [current, setCurrent] = useState<{ scope: string; attempt: number; result: FeatureTaskQuery<T> } | null>(null);
  useEffect(() => {
    let currentRequest = true;
    void load().then(
      (rows) => { if (currentRequest) setCurrent({ scope, attempt, result: { kind: "ready", rows } }); },
      (cause) => {
        if (currentRequest) setCurrent({ scope, attempt, result: { kind: "error", rows: [], message: errorMessage(cause) } });
      },
    );
    return () => { currentRequest = false; };
  }, [scope, attempt, load]);
  const query: FeatureTaskQuery<T> =
    current?.scope === scope && current.attempt === attempt ? current.result : { kind: "loading", rows: [] };
  return { query, reload: () => setAttempt((value) => value + 1) };
}


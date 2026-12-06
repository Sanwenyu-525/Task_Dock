import { useEffect, useState } from "react";
import { Dialog } from "../../../../components/ui";
import { errorMessage } from "../../../../lib/errors";
import { getOlderActivity, type Lifecycle } from "./api";
import { EvidenceDetail } from "./LifecycleJournal";

export default function GateEvidenceDialog({ data, id, onClose }: { data: Lifecycle; id: string; onClose: () => void }) {
  const [evidence, setEvidence] = useState(() => data.evidence.find((row) => row.id === id));
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (evidence) return;
    let active = true;
    setError("");
    async function read() {
      let cursor = data.activity.at(-1)?.revision;
      while (active && cursor && cursor > 1) {
        const page = await getOlderActivity(data.projectId, cursor);
        if (!active) return;
        const row = page.evidence.find((record) => record.id === id);
        if (row) { setEvidence(row); return; }
        if (!page.nextBeforeRevision || page.nextBeforeRevision >= cursor) break;
        cursor = page.nextBeforeRevision;
      }
      if (active) setError("在本项目的历史记录中找不到这条依据。");
    }
    void read().catch((cause) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [data, id, evidence, attempt]);
  return <Dialog open onClose={onClose} title={evidence?.title ?? "评审依据"}>
    {evidence ? <EvidenceDetail row={evidence} /> : error ? <p role="alert" className="gl-error">
      {error} <button className="ws-btn" onClick={() => setAttempt((n) => n + 1)}>重新读取</button>
    </p> : <p role="status">正在读取评审依据…</p>}
  </Dialog>;
}

import { useEffect, useState } from "react";
import type { VisualTemplateOrigin } from "../../lib/collab";
import { collabVisualResourceGet, type VisualResource } from "../../lib/collabResources";
import { errorMessage } from "../../lib/errors";
import { Dialog, InlineDisclosure } from "../ui";

type ResourceState =
  | { status: "loading" }
  | { status: "ready"; resource: VisualResource }
  | { status: "error"; message: string };

function PinnedTemplateDialog({ origin, onClose }: {
  origin: VisualTemplateOrigin;
  onClose: () => void;
}) {
  const { id, version, sha256 } = origin;
  const [state, setState] = useState<ResourceState>({ status: "loading" });

  useEffect(() => {
    let active = true;
    void collabVisualResourceGet(id, version).then((resource) => {
      if (!active) return;
      if (resource.kind !== "template" || resource.id !== id ||
          resource.version !== version || resource.contentSha256 !== sha256) {
        setState({ status: "error", message: "目录内容与创建记录不一致，未显示替代资源。" });
        return;
      }
      setState({ status: "ready", resource });
    }, (error) => {
      if (active) setState({ status: "error", message: errorMessage(error) });
    });
    return () => { active = false; };
  }, [id, version, sha256]);

  return (
    <Dialog open onClose={onClose} title="创建模板来源" size="lg">
      <div className="vwb-catalog">
        <p>{id} · v{version}</p>
        <p className="vwb-doc-meta">创建时的 SHA-256：<code>{sha256}</code></p>
        {state.status === "loading" && <p role="status">正在读取创建时的版本…</p>}
        {state.status === "error" && <p role="alert">无法查看创建模板：{state.message}</p>}
        {state.status === "ready" && (
          <>
            <strong>{state.resource.name}</strong>
            <p>{state.resource.description}</p>
            <InlineDisclosure title="查看模板内容（JSON）">
              <pre>{JSON.stringify(state.resource.content, null, 2)}</pre>
            </InlineDisclosure>
          </>
        )}
      </div>
    </Dialog>
  );
}

export default function VisualTemplateOriginDetails({ origin }: { origin: VisualTemplateOrigin }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn ghost small vwb-origin-action" onClick={() => setOpen(true)}
        aria-label="查看创建模板">
        <span>{origin.id}</span><span className="vwb-chip">v{origin.version}</span>
      </button>
      {open && <PinnedTemplateDialog origin={origin} onClose={() => setOpen(false)} />}
    </>
  );
}

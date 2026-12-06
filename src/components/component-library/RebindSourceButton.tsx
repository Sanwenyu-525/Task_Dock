import { useEffect, useRef, useState } from "react";
import { t } from "../../i18n";
import { addComponentSource, probeProjectFramework, type FrameworkProbe } from "../../lib/componentLibrary/ipc";
import type { ComponentSourceSummary } from "../../lib/componentLibrary/manifestTypes";
import { pickFolder } from "../../lib/filesWorkspace/folderPicker";
import { Dialog } from "../ui/Dialog";

interface Props {
  source: ComponentSourceSummary;
  projectId: string | null;
  disabled?: boolean;
  onRebound: (source: ComponentSourceSummary) => void;
}

export default function RebindSourceButton({ source, projectId, disabled, onRebound }: Props) {
  const [pending, setPending] = useState<{ path: string; probe: FrameworkProbe } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function chooseDirectory() {
    setError(null);
    setBusy(true);
    try {
      const picked = await pickFolder({ title: t("cl.rebind.pick", { name: source.name }) });
      if (!active.current || picked.status === "cancelled") return;
      if (picked.status === "invalid") throw new Error(picked.reason);
      const probe = await probeProjectFramework(picked.path);
      if (active.current) setPending({ path: picked.path, probe });
    } catch (cause) {
      if (active.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (active.current) setBusy(false);
    }
  }

  async function confirm() {
    if (!pending?.probe.supported || busy) return;
    setBusy(true);
    setError(null);
    try {
      const rebound = await addComponentSource({
        sourceId: source.id,
        rootPath: pending.path,
        scope: source.scope === "project" ? "project" : "global",
        projectId: source.scope === "project" ? projectId : null,
      });
      if (!active.current) return;
      setPending(null);
      onRebound(rebound);
    } catch (cause) {
      if (active.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (active.current) setBusy(false);
    }
  }

  if (source.sourceKind !== "local_project" || source.rootPath !== null) return null;
  return <>
    <button type="button" className="btn sm cl-ghost" onClick={() => void chooseDirectory()} disabled={disabled || busy}>
      {busy && !pending ? t("cl.rebind.checking") : t("cl.rebind.action")}
    </button>
    {!pending && error && <span role="alert">{error}</span>}
    <Dialog open={Boolean(pending)} onClose={() => { if (!busy) { setPending(null); setError(null); } }}
      title={t("cl.rebind.title")} size="sm" footer={<>
        <button type="button" className="btn sm cl-ghost" disabled={busy} onClick={() => { setPending(null); setError(null); }}>{t("cl.add.cancel")}</button>
        <button type="button" className="btn sm primary" disabled={busy || !pending?.probe.supported} onClick={() => void confirm()}>
          {busy ? t("cl.rebind.binding") : t("cl.rebind.confirm")}
        </button>
      </>}>
      <div className="cl-add-dialog">
        <p>{t("cl.rebind.detail", { name: source.name })}</p>
        <dl className="cl-add-facts">
          <dt>{t("cl.add.scope")}</dt><dd>{t(source.scope === "project" ? "cl.scope.project" : "cl.scope.global")}</dd>
          <dt>{t("cl.rebind.directory")}</dt><dd className="cl-path">{pending?.path}</dd>
          <dt>{t("cl.add.stack")}</dt><dd>{pending?.probe.framework} / {pending?.probe.language}</dd>
        </dl>
        {!pending?.probe.supported && <p role="alert">{pending?.probe.reason}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  </>;
}

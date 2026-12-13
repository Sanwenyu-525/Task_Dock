import { useState } from "react";
import { Check, ChevronDown, ChevronUp, Maximize, Search, X } from "lucide-react";
import { t } from "../../i18n";
import { Dialog } from "../ui/Dialog";
import { isDesignImportAvailable, nativeDesignImportApi } from "../../lib/componentLibrary/designImportApi";
import DesignImportView from "./DesignImportView";
import DesignProposalWorkbench from "./DesignProposalWorkbench";
import { readProposalChoice, saveProposalChoice, type ProposalId } from "./proposalPreviewStorage";
import "./proposal-preview.css";

const variants = [
  { id: "A", name: "cl.proposal.a", summary: "cl.proposal.aHint" },
  { id: "B", name: "cl.proposal.b", summary: "cl.proposal.bHint" },
  { id: "C", name: "cl.proposal.c", summary: "cl.proposal.cHint" },
] as const;

function Sample({ id }: { id: ProposalId }) {
  const findControls = (
    <span className="cl-proposal-find">
      <Search size={14} />
      <span>{t("cl.proposal.find")}</span>
      <span className="cl-proposal-match">1/3</span>
      <ChevronUp size={13} />
      <ChevronDown size={13} />
      <X size={13} />
    </span>
  );
  return (
    <div className="cl-proposal-sample" data-variant={id} aria-hidden="true">
      <div className="cl-proposal-sample-toolbar">
        <span className="cl-proposal-file">notes.md</span>
        {id === "A" ? <span className="cl-proposal-a"><Search size={14} />{t("cl.proposal.find")}</span> : null}
      </div>
      <div className="cl-proposal-sample-body">
        {id === "B" ? findControls : null}
        <ol>
          <li><strong>Workspace notes</strong></li>
          <li>Before publishing, <mark>find</mark> the latest draft.</li>
          <li>Then review each matching entry.</li>
          <li><mark>Find</mark> related notes in the index.</li>
          <li>Click <mark>Find</mark> to check a different word.</li>
        </ol>
        {id === "C" ? findControls : null}
      </div>
    </div>
  );
}

export default function ProposalPreviewPanel({ projectId }: { projectId: string | null }) {
  return <ProposalPreviewScope key={JSON.stringify(projectId)} projectId={projectId} />;
}

function ProposalPreviewScope({ projectId }: { projectId: string | null }) {
  const [choice, setChoice] = useState(() => readProposalChoice(projectId));
  const { selected, readFailed } = choice;
  const [preview, setPreview] = useState<ProposalId | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [showSamples, setShowSamples] = useState(false);
  const [showLegacy, setShowLegacy] = useState(false);

  function choose(id: ProposalId) {
    if (!saveProposalChoice(projectId, id)) {
      setSaveFailed(true);
      return;
    }
    setChoice({ selected: id, readFailed: false });
    setSaveFailed(false);
  }

  const active = variants.find(variant => variant.id === preview);
  return (
    <section className="cl-proposal-panel" aria-label={t("cl.tab.proposals")}>
      <p className="cl-proposal-unavailable">{t("cl.proposal.unavailable")}</p>
      {isDesignImportAvailable() && <DesignProposalWorkbench projectId={projectId} />}
      <section className="cl-proposal-samples" aria-label={t("cl.proposal.sample")}>
      <button type="button" className="btn ghost sm" aria-expanded={showSamples}
        onClick={() => setShowSamples(value => !value)}>
        {showSamples ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}{t("cl.proposal.sample")}
      </button>
      {showSamples && <>
      <header className="cl-proposal-header">
        <div>
          <h2>{t("cl.proposal.title")}</h2>
          <p>{t("cl.proposal.hint")}</p>
        </div>
      </header>
      <span role={saveFailed || readFailed ? "alert" : "status"} className="cl-proposal-status">
        {saveFailed ? t("cl.proposal.saveError") : readFailed ? t("cl.proposal.readError")
          : selected ? t("cl.proposal.current", { id: selected }) : null}
      </span>
      <div className="cl-proposal-cards">
        {variants.map(variant => (
          <article key={variant.id} className="cl-proposal-card" data-selected={selected === variant.id}>
            <h3><span className="cl-proposal-letter">{variant.id}</span>{t(variant.name)}</h3>
            <Sample id={variant.id} />
            <p>{t(variant.summary)}</p>
            <div className="cl-proposal-actions">
              <button type="button" className="btn sm" aria-label={t("cl.proposal.open", { id: variant.id })}
                onClick={() => setPreview(variant.id)}>
                <Maximize size={13} aria-hidden="true" />{t("cl.proposal.enlarge")}
              </button>
              <button type="button" className="btn sm" aria-label={t("cl.proposal.choose", { id: variant.id })}
                aria-pressed={selected === variant.id} onClick={() => choose(variant.id)}>
                {selected === variant.id ? <Check size={14} aria-hidden="true" /> : null}
                {t(selected === variant.id ? "cl.proposal.selected" : "cl.proposal.select")}
              </button>
            </div>
          </article>
        ))}
      </div>
      <Dialog open={Boolean(active)} onClose={() => setPreview(null)} size="lg"
        title={active ? active.id + " · " + t(active.name) : t("cl.tab.proposals")}>
        {active ? <div className="cl-proposal-large"><Sample id={active.id} /><p>{t(active.summary)}</p></div> : null}
      </Dialog>
      </>}
      </section>
      {isDesignImportAvailable() ? <section className="cl-proposal-legacy">
        <button type="button" className="btn ghost sm" aria-expanded={showLegacy} onClick={() => setShowLegacy(value => !value)}>
          {showLegacy ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}{t("cl.designImport.heading")}
        </button>
        {showLegacy && <DesignImportView api={nativeDesignImportApi} projectId={projectId} />}
      </section>
        : <p className="cl-design-import cl-design-import-unavailable">{t("cl.designImport.desktopOnly")}</p>}
    </section>
  );
}

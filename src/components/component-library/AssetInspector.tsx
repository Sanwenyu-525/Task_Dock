import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type RefObject } from "react";
import { t } from "../../i18n";
import WorkspaceState from "../ui/WorkspaceState";
import FocusWorkbench from "./FocusWorkbench";
import type { CatalogAsset } from "./catalogModel";

type Props = ComponentProps<typeof FocusWorkbench> & {
  loadDetail?: (asset: CatalogAsset) => Promise<CatalogAsset>;
  panelRef: RefObject<HTMLElement | null>;
};

/** The caller keys this inspector by asset. A slow response from the old selection is discarded. */
export default function AssetInspector({ loadDetail, panelRef, ...props }: Props) {
  const [detail, setDetail] = useState<CatalogAsset | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const moveFocus = useRef(false);

  useEffect(() => {
    if (!loadDetail) return;
    let active = true;
    loadDetail(props.asset).then(
      item => {
        if (!active) return;
        const panel = panelRef.current;
        moveFocus.current = !!panel?.matches('[aria-modal="true"]') && panel.contains(document.activeElement);
        setDetail(item);
      },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [loadDetail, props.asset, attempt, panelRef]);

  useLayoutEffect(() => {
    if (moveFocus.current) {
      panelRef.current?.querySelector<HTMLElement>("[data-close-inspector]")?.focus({ preventScroll: true });
      moveFocus.current = false;
    }
  }, [detail, failed, panelRef]);

  if (!loadDetail || detail) return <FocusWorkbench {...props} asset={detail ?? props.asset} />;
  return <WorkspaceState kind={failed ? "error" : "loading"} title={props.asset.name}
    hint={t(failed ? "cl.detail.loadFailed" : "cl.detail.loading")}
    action={<>
      {failed && <button key="retry" type="button" className="btn sm" onClick={() => {
        const panel = panelRef.current;
        moveFocus.current = !!panel?.matches('[aria-modal="true"]') && panel.contains(document.activeElement);
        setFailed(false);
        setAttempt(value => value + 1);
      }}>{t("cl.detail.retry")}</button>}
      <button key="back" type="button" className="btn sm cl-ghost" data-close-inspector onClick={props.onBack}>{t("cl.view.back")}</button>
    </>} />;
}

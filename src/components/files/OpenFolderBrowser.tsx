import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, ChevronRight, Folder, FolderTree, HardDrive } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import type { FsVolumeCatalogResult } from "../../lib/bridge";
import { validateAddressPath } from "../../lib/filesWorkspace/addressInput";
import {
  DIR_LOAD_LIMIT, DIR_WATCH_PAGING_OVERLAP, PAGING_STALLED,
  ensureDir, getDirState, loadMore, refreshDir, subscribeDir,
} from "../../lib/filesWorkspace/dirCache";
import { joinPath, normalizePath, parentOf } from "../../lib/filesWorkspace/pathUtils";
import CollapsibleSection from "../ui/CollapsibleSection";
import { browseableMounts, mountDisplayName } from "./folderLocationVolumes";
import "./open-folder-browser.css";

export interface FolderBrowserProps {
  initialPath: string;
  draftPath: string;
  showHidden: boolean;
  onPick: (path: string) => void;
}

interface BrowserProps extends FolderBrowserProps {
  catalog: { status: "loading" } | { status: "error" } | { status: "ready"; data: FsVolumeCatalogResult };
  retryCatalog: () => void;
}

type Navigate = (path: string) => void;
const ROW_BATCH = 80;

function FolderRow({ path, name, drive, enter }: { path: string; name: string; drive?: boolean; enter: Navigate }) {
  const Icon = drive ? HardDrive : Folder;
  return (
    <div className="fw-dir-row">
      <button type="button" className="fw-dir-row-main" title={path} onClick={() => enter(path)}>
        <Icon size={14} aria-hidden="true" />
        <span className="fw-browser-name">{name}</span>
        <ChevronRight size={13} aria-hidden="true" />
      </button>
    </div>
  );
}

/** 共用弹窗已读取的卷快照；得到盘符并不意味着可以提前枚举这些卷。 */
function Drives({ catalog, retryCatalog, enter }: Pick<BrowserProps, "catalog" | "retryCatalog"> & { enter: Navigate }) {
  const { t } = useLocale();
  if (catalog.status === "loading") return <p className="fw-location-message" role="status">{t("fw.dialog.volumesLoading")}</p>;
  if (catalog.status === "error") {
    return (
      <div className="fw-location-error">
        <p className="fw-pick-error" role="alert">{t("fw.dialog.volumesError")}</p>
        <button type="button" className="btn ghost small" onClick={retryCatalog}>{t("common.retry")}</button>
      </div>
    );
  }
  const mounts = new Set(catalog.data.items
    .filter((volume) => volume.status === "ready" && volume.capabilities.canRead !== false)
    .flatMap(browseableMounts));
  return (
    <>
      {Array.from(mounts, (path) => (
        <FolderRow key={path} path={path} name={mountDisplayName(path)} drive enter={enter} />
      ))}
      {(catalog.data.partial || !mounts.size) && (
        <div className="fw-location-error">
          <p className="fw-location-message" role="status">
            {catalog.data.partial ? t("fw.dialog.volumesPartial") : t("fw.dialog.directoryBrowser.noDrives")}
          </p>
          <button type="button" className="btn ghost small" onClick={retryCatalog}>{t("common.retry")}</button>
        </div>
      )}
    </>
  );
}

/** 由 path + showHidden 决定组件身份，切层时先丢弃旧列表、滚动位置和订阅。 */
function ChildFolders({ path, showHidden, enter }: { path: string; showHidden: boolean; enter: Navigate }) {
  const { t } = useLocale();
  const [dir, setDir] = useState(() => ({ ...getDirState(path, showHidden) }));
  const [visible, setVisible] = useState(ROW_BATCH);
  useEffect(() => {
    ensureDir(path, showHidden);
    const unsubscribe = subscribeDir(path, showHidden, (snapshot) => setDir({ ...snapshot }));
    setDir({ ...getDirState(path, showHidden) });
    return unsubscribe;
  }, [path, showHidden]);

  const folders = useMemo(() => dir.listing?.filter((item) => item.kind === "dir") ?? [], [dir.listing]);
  const capped = dir.limitReached || dir.error === DIR_LOAD_LIMIT;
  const stale = dir.watchPagingInvalidated || dir.error === DIR_WATCH_PAGING_OVERLAP || dir.error === PAGING_STALLED;
  const pending = dir.loading || (!dir.listing && !dir.error);
  const more = dir.hasMore && !stale && !capped;
  return (
    <div className="fw-browser-list" aria-busy={pending}>
      {folders.slice(0, visible).map(({ name }) => (
        <FolderRow key={name} path={joinPath(path, name)} name={name} enter={enter} />
      ))}
      {pending && <p className="fw-location-message" role="status">{t("common.loading")}</p>}
      {dir.skippedUnreadable && <p className="fw-location-message" role="status">{t("fw.status.unreadableEntries")}</p>}
      {!pending && !capped && !stale && !dir.error && !dir.skippedUnreadable && !more && !folders.length && (
        <p className="fw-location-message" role="status">{t("fw.dialog.directoryBrowser.empty")}</p>
      )}
      {capped && <p className="fw-location-message" role="status">{t("fw.dialog.directoryBrowser.limit")}</p>}
      {!pending && !capped && (stale || dir.error) && (
        <div className="fw-location-error">
          <p className="fw-pick-error" role="alert">
            {stale ? t("fw.status.pagingStalled") : t("fw.dialog.directoryBrowser.failed")}
          </p>
          <button type="button" className="btn ghost small"
            onClick={() => more ? loadMore(path, showHidden) : void refreshDir(path, showHidden)}>
            {t("common.retry")}
          </button>
        </div>
      )}
      {/* 当前页只有普通文件也要提供下一页；偏移用 dirCache 的原始磁盘游标。 */}
      {(visible < folders.length || (more && !dir.error)) && (
        <button type="button" className="fw-load-more" disabled={pending}
          onClick={() => visible < folders.length ? setVisible(visible + ROW_BATCH) : loadMore(path, showHidden)}>
          {t("fw.status.loadMore")}
        </button>
      )}
    </div>
  );
}

function DirectoryLevel({ initialPath, draftPath, showHidden, onPick, catalog, retryCatalog }: BrowserProps) {
  const { t } = useLocale();
  // 仅在展开时采用已输入的绝对路径；手输过程中不逐键请求目录。
  const [path, setPath] = useState(() => {
    const draft = normalizePath(draftPath);
    return validateAddressPath(draft).ok ? draft : initialPath;
  });
  const toolbar = useRef<HTMLDivElement>(null);
  function enter(next: string) {
    toolbar.current?.focus({ preventScroll: true });
    setPath(next);
    if (next) onPick(next);
  }
  const parent = parentOf(path);
  const drives = t("fw.dialog.directoryBrowser.drives");
  return (
    <>
      <div ref={toolbar} className="fw-browser-nav" tabIndex={-1} role="group" aria-label={path || drives}>
        {path && (
          <button type="button" className="btn ghost small" onClick={() => enter("")}>
            <HardDrive size={15} aria-hidden="true" />
            {drives}
          </button>
        )}
        {parent && (
          <button type="button" className="btn ghost small"
            onClick={() => enter(parent)}>
            <ArrowUp size={15} aria-hidden="true" />
            {t("fw.pane.up")}
          </button>
        )}
        <span className="fw-browser-name fw-browser-path" title={path || drives} aria-live="polite">{path || drives}</span>
        {path && normalizePath(draftPath) !== path && (
          <button type="button" className="btn ghost small" onClick={() => onPick(path)}>
            {t("fw.dialog.directoryBrowser.use")}
          </button>
        )}
      </div>
      {path ? (
        <ChildFolders key={JSON.stringify([path, showHidden])} path={path} showHidden={showHidden} enter={enter} />
      ) : (
        <div className="fw-browser-list">
          <Drives catalog={catalog} retryCatalog={retryCatalog} enter={enter} />
        </div>
      )}
    </>
  );
}

export default function OpenFolderBrowser(props: BrowserProps) {
  const { t } = useLocale();
  return (
    <CollapsibleSection className="fw-folder-browser" title={t("fw.dialog.directoryBrowser.title")}
      icon={<FolderTree size={15} />}>
      <DirectoryLevel {...props} />
    </CollapsibleSection>
  );
}

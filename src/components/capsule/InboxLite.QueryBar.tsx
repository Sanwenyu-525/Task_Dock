//! 收集箱快速收集的查询工具条（胶囊内）：搜索 + 状态/类型筛选 + 批量开关。
//!
//! 纯展示 + 回调：查询防抖与数据请求由 `InboxLite` 主骨架负责，本组件不订阅 store。
//! 状态与类型走后端查询（chip 仅表达当前筛选），类型 chip 行在窄面板内横向滚动，
//! 不撑破 280px 宽度。

import { ListChecks } from "lucide-react";
import type { CaptureKind } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";
import { useHorizontalWheelScroll } from "./useHorizontalWheelScroll";
import { SearchField } from "../ui";
import type { CaptureLiteStatus } from "../../store/useCaptureStore";

interface InboxLiteQueryBarProps {
  status: CaptureLiteStatus;
  onStatusChange: (next: CaptureLiteStatus) => void;
  kindFilter: CaptureKind | null;
  onKindChange: (next: CaptureKind | null) => void;
  searchInput: string;
  onSearchChange: (value: string) => void;
  batchMode: boolean;
  onToggleBatch: () => void;
  disabled?: boolean;
}

const KINDS: readonly (CaptureKind | null)[] = [null, "task", "idea", "text", "todo", "link"];

const KIND_LABEL_KEYS = {
  task: "capsule.inbox.kind.task",
  idea: "capsule.inbox.kind.idea",
  text: "capsule.inbox.kind.text",
  todo: "capsule.inbox.kind.todo",
  link: "capsule.inbox.kind.link",
} as const;

export default function InboxLiteQueryBar({
  status,
  onStatusChange,
  kindFilter,
  onKindChange,
  searchInput,
  onSearchChange,
  batchMode,
  onToggleBatch,
  disabled = false,
}: InboxLiteQueryBarProps) {
  const { t } = useLocale();
  const kindsRef = useHorizontalWheelScroll<HTMLDivElement>();

  return (
    <div className="cap-inbox-query">
      <div className="cap-inbox-search-row">
        <SearchField
          value={searchInput}
          onChange={onSearchChange}
          placeholder={t("capsule.inbox.searchPlaceholder")}
          ariaLabel={t("capsule.inbox.searchAria")}
          clearLabel={t("capsule.inbox.searchClear")}
          size="compact"
          className="cap-search ui-search--capsule"
        />
        <button
          type="button"
          className={`cap-iconbtn cap-batch-toggle${batchMode ? " is-active" : ""}`}
          aria-label={t(batchMode ? "capsule.inbox.batchExit" : "capsule.inbox.batchEnter")}
          aria-pressed={batchMode}
          data-tip={t(batchMode ? "capsule.inbox.batchExit" : "capsule.inbox.batchEnter")}
          disabled={disabled}
          onClick={onToggleBatch}
        >
          <ListChecks size={15} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>

      <div className="cap-inbox-filter-row">
        <div className="cap-inbox-status" role="group" aria-label={t("capsule.inbox.statusAria")}>
          {(["inbox", "all"] as const).map((value) => (
            <button
              key={value}
              type="button"
              className="cap-filter-chip"
              aria-pressed={status === value}
              disabled={disabled}
              onClick={() => onStatusChange(value)}
            >
              {t(value === "inbox" ? "capsule.inbox.status.inbox" : "capsule.inbox.status.all")}
            </button>
          ))}
        </div>
        <div
          ref={kindsRef}
          className="cap-inbox-kinds"
          role="group"
          aria-label={t("capsule.inbox.kindAria")}
        >
          {KINDS.map((kind) => (
            <button
              key={kind ?? "all"}
              type="button"
              className="cap-filter-chip"
              aria-pressed={kindFilter === kind}
              disabled={disabled}
              onClick={() => onKindChange(kind)}
            >
              {kind === null
                ? t("capsule.inbox.kind.all")
                : t(KIND_LABEL_KEYS[kind])}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

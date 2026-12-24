/** Rendered discovery status shared by page and modal app pickers. */
import type { ReactNode } from "react";
import { Monitor, Plus, RefreshCw } from "lucide-react";
import Spinner from "../ui/Spinner";
import type { ScanProgress } from "../../store/useNavigationStore";

// 来源诊断文案与扫描结果共享纯函数一起放在 lib/appDiscovery（完整面板/胶囊扫描也复用）；
// 这里保留原导出名，AppPicker 与既有测试的导入路径不变。
export { scanDiscoveryIssueText, scanProgressIssueText } from "../../lib/appDiscovery";

/** 上次扫描时间：无法解析时返回空串，不伪造时间。 */
export function formatScanTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

interface ScanPresentation {
  scan: { scanned_at: string } | null;
  scanProgress: ScanProgress | null;
  scanError: string | null;
  scanFailedFresh: boolean;
  scanCancelled: boolean;
  scanUnscanned: boolean;
  scanRefreshing: boolean;
  scanPartial: boolean;
  scanIncomplete: boolean;
  scanIssue: string;
  scanProgressIssue: string;
  scanning: boolean;
  isPage: boolean;
  query: string;
  cancelButtonDisabled: boolean;
  cancelButtonLabel: () => string;
  onRefresh: () => void;
  onCancel: () => void;
  onChooseWindow: () => void;
  onManual: () => void;
}

/** Stateless renderers: scan lifecycle, actions, and focus remain owned by the picker. */
export function appPickerScanStatus({
  scan, scanProgress, scanError, scanFailedFresh, scanCancelled, scanUnscanned, scanRefreshing,
  scanPartial, scanIncomplete, scanIssue, scanProgressIssue, scanning, isPage, query,
  cancelButtonDisabled, cancelButtonLabel, onRefresh, onCancel, onChooseWindow, onManual,
}: ScanPresentation) {
  /**
   * 扫描进度文案：只展示真实信息（已发现数 + 已完成来源数），不编造百分比。
   * 首批事件返回前来源总数未知，至少给出真实的已发现数，避免第二行空白。
   */
  function scanProgressText(): string {
    if (!scanProgress) return "";
    const found = `已发现 ${scanProgress.discovered} 个`;
    if (scanProgress.sourcesTotal <= 0) return found;
    return `${found} · 已扫描来源 ${scanProgress.sourcesDone}/${scanProgress.sourcesTotal}`;
  }

  /**
   * 扫描状态提示（页面与弹层共用）：
   * 未扫描 / 首次失败按列表区常规布局靠左；仅扫描中在可用列表区域水平+垂直居中。
   * 外框类名固定，切换状态只换修饰类，不改变外框高度。
   */
  function renderScanGate() {
    let content: ReactNode = null;
    if (scanFailedFresh) {
      content = (
        <div className="empty-hint error-text" role="alert">
          应用扫描失败：{scanError}
          <button className="btn sm" onClick={onRefresh}>
            扫描本机应用
          </button>
        </div>
      );
    } else if (scanCancelled && !scan) {
      // 首次扫描被取消：既不是失败也不是「未扫描」，必须明确说明并保留重扫入口。
      content = (
        <div className="picker-unscanned" role="status">
          <div className="picker-unscanned-title">扫描已取消</div>
          <div className="picker-unscanned-desc">
            已停止后续来源（包括应用商店读取），不会在后台继续扫描；可以随时重新扫描。
          </div>
          <button className="btn primary sm" onClick={onRefresh}>
            重新扫描
          </button>
        </div>
      );
    } else if (scanUnscanned) {
      // 首次进入：三种添加方式平铺成入口卡，而不是一张贴着左上角的小提示。
      // 扫描仍是最常用路径，保持主按钮；另外两条路径与顶部工具栏同源，文案一致。
      content = isPage ? (
        <div className="picker-unscanned picker-unscanned--intro">
          <div className="picker-unscanned-head">
            <div className="picker-unscanned-title">尚未扫描本机应用</div>
            <div className="picker-unscanned-desc">
              点击「扫描本机应用」查找可以添加的桌面程序；也可以从当前窗口选择或手动添加。
            </div>
          </div>
          <div className="picker-entry-grid">
            <div className="picker-entry is-primary">
              <span className="picker-entry-icon" aria-hidden="true">
                <RefreshCw size={16} />
              </span>
              <span className="picker-entry-text">
                <strong>扫描并添加</strong>
                <em>开始菜单、注册表与应用商店，不扫描全盘</em>
              </span>
              <button type="button" className="btn primary sm" onClick={onRefresh}>
                扫描本机应用
              </button>
            </div>
            <div className="picker-entry">
              <span className="picker-entry-icon" aria-hidden="true">
                <Monitor size={16} />
              </span>
              <span className="picker-entry-text">
                <strong>从当前窗口选择</strong>
                <em>读取已打开窗口所属的程序</em>
              </span>
              <button
                type="button"
                className="btn sm"
                onClick={onChooseWindow}
              >
                选择窗口
              </button>
            </div>
            <div className="picker-entry">
              <span className="picker-entry-icon" aria-hidden="true">
                <Plus size={16} />
              </span>
              <span className="picker-entry-text">
                <strong>手动添加</strong>
                <em>填写程序、网址或目录路径</em>
              </span>
              <button type="button" className="btn sm" onClick={onManual}>
                手动填写
              </button>
            </div>
          </div>
        </div>
      ) : (
        // 弹层里列表区只有 260px 高：保持原来的紧凑单卡，避免入口卡把主按钮
        // 推到可视区之外，需要滚动才能开始扫描。
        <div className="picker-unscanned" role="status">
          <div className="picker-unscanned-title">尚未扫描本机应用</div>
          <div className="picker-unscanned-desc">
            点击「扫描本机应用」查找可以添加的桌面程序；也可以从当前窗口选择或手动添加。
          </div>
          <button type="button" className="btn primary sm" onClick={onRefresh}>
            扫描本机应用
          </button>
        </div>
      );
    } else if (scanRefreshing) {
      const progress = scanProgressText();
      // 两行结构：第一行是动作与图标，第二行是真实进度（已发现数 / 来源数）。
      // 不塞进同一行，避免窄窗与高 DPI 下拥挤、错位换行。
      content = (
        <div className="empty-hint picker-scanning" role="status">
          <span className="picker-scanning-line">
            <Spinner size={12} /> 正在扫描本机应用…
          </span>
          {progress && <span className="picker-scan-progress">{progress}</span>}
          {/* 明确的取消入口：点击只通知后端停止后续来源，界面仍等真实返回再结束加载态。 */}
          <button
            className="btn sm"
            onClick={onCancel}
            disabled={cancelButtonDisabled}
          >
            {cancelButtonLabel()}
          </button>
        </div>
      );
    }
    if (!content) return null;
    return (
      <div
        className={`picker-scan-state ${scanRefreshing ? "picker-scan-state--center" : "picker-scan-state--top"}`}
      >
        {content}
      </div>
    );
  }

  /** 已有结果时的失败 / 部分成功 / 取消提示：区分「上次结果仍可用」与「仅有部分结果」。 */
  function renderScanNotices() {
    if (!scan) return null;
    return (
      <>
        {scanError && (
          <div className="empty-hint error-text" role={scanPartial ? "alert" : "status"}>
            {scanPartial
              ? `扫描未完成，当前仅显示已发现的部分结果（不完整）：${scanError}`
              : `扫描刷新失败，当前显示上次结果：${scanError}`}
            <button className="btn sm" onClick={onRefresh}>
              重试
            </button>
          </div>
        )}
        {scanCancelled && !scanError && (
          <div className="empty-hint picker-scan-warn" role="status">
            {scanPartial
              ? "扫描已取消，当前仅显示取消前已发现的部分结果（不完整）。"
              : "扫描已取消，当前显示上次扫描结果。"}
            <button className="btn sm" onClick={onRefresh}>
              重新扫描
            </button>
          </div>
        )}
        {scanIncomplete && (
          <div className="empty-hint picker-scan-warn" role="status">
            应用发现可能不完整：{scanIssue}。
            <button className="btn sm" onClick={onRefresh}>
              重新扫描
            </button>
          </div>
        )}
      </>
    );
  }

  /** 结果摘要：数量 + 上次扫描时间 + 是否正在刷新，细节留在 diagnostics。 */
  function renderScanSummary(total: number) {
    if (!scan) return null;
    // 取消前的中途结果不标注「上次扫描」时间：那不是一次完整扫描的时间。
    const showScanTime = scan.scanned_at && !(scanCancelled && scanPartial);
    return (
      <div className="picker-count" role="status">
        共 {total} 个{query.trim() ? "匹配" : "可添加"}应用
        {showScanTime ? ` · 上次扫描 ${formatScanTime(scan.scanned_at)}` : ""}
        {scanning
          ? scanProgressText()
            ? ` · 正在扫描（${scanProgressText()}）`
            : " · 正在扫描…"
          : ""}
        {scanCancelled ? " · 扫描已取消" : ""}
        {scanIncomplete ? " · 部分来源失败" : ""}
        {scanProgressIssue ? ` · ${scanProgressIssue}` : ""}
      </div>
    );
  }

  return { scanProgressText, renderScanGate, renderScanNotices, renderScanSummary };
}

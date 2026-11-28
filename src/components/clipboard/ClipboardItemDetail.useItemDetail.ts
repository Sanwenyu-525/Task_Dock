//! 从 ClipboardItemDetail 拆出的状态与副作用 hook：条目取数、文件路径状态批量查询、
//! OCR 请求的切换/卸载取消，以及详情页内全部展示态。
//! 副作用的建立时机、依赖数组、alive 守卫与 cleanup 顺序与原组件保持一致；
//! 动作分发（复制/收藏/删除等）仍留在主组件，本 hook 只暴露状态与 setter。

import { useEffect, useRef, useState } from "react";
import {
  clipboardItem,
  clipboardOcrCancel,
  clipboardPathStatus,
  type ClipboardItem,
} from "../../lib/bridge";
import { errorMessage, normalizeError } from "../../lib/errors";
import { useUiStore } from "../../store/useUiStore";
import {
  normalizePathState,
  type OcrView,
  type PathState,
} from "./ClipboardItemDetail.helpers";

export function useItemDetail(itemId: string, onBack: () => void) {
  const showToast = useUiStore((s) => s.showToast);
  const [item, setItem] = useState<ClipboardItem | null>(null);
  const [htmlView, setHtmlView] = useState<"read" | "source">("read");
  const [codeView, setCodeView] = useState<boolean | null>(null); // null = 未决定，用自动识别
  const [lightbox, setLightbox] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [pathStates, setPathStates] = useState<Record<string, PathState>>({});
  /** 批量状态查询是否失败：失败时所有路径按「未知」处理，绝不按「存在」放行。 */
  const [pathCheckFailed, setPathCheckFailed] = useState(false);
  /**
   * 失败是否属于「后台繁忙」（并发配额已满）：与「无法确认状态」共用 unknown 语义，
   * 但提示文案要区分，避免把繁忙误说成文件丢失。查询失败不做自动重试，
   * 只在用户重新进入详情时再试一次。
   */
  const [pathCheckBusy, setPathCheckBusy] = useState(false);
  /** 图片文字识别面板：结果留在本详情内，不另开弹窗。 */
  const [ocr, setOcr] = useState<OcrView>({ kind: "idle" });
  /** 当前有效请求 id；切换条目/卸载时据此精准取消，迟到的旧结果不落地。 */
  const activeOcr = useRef<string | null>(null);

  // 切换条目或离开详情：立即取消进行中的识别，丢弃旧结果，面板回到初始态。
  useEffect(() => {
    setOcr({ kind: "idle" });
    setLightbox(false);
    return () => {
      const rid = activeOcr.current;
      activeOcr.current = null;
      if (rid) void clipboardOcrCancel(rid).catch(() => {});
    };
  }, [itemId]);

  useEffect(() => {
    let alive = true;
    setItem(null);
    setLightbox(false);
    clipboardItem(itemId)
      .then((i) => {
        if (alive) setItem(i);
      })
      .catch((e) => {
        if (alive) {
          showToast(`读取条目失败：${errorMessage(e)}`, { kind: "error" });
          onBack();
        }
      });
    return () => {
      alive = false;
    };
  }, [itemId]);

  // 文件存在性一次性批量查询（≤200 条），用于区分「已移动/删除」与「无权限」
  const pathsKey = (item?.file_paths ?? []).join("\n");
  useEffect(() => {
    if (!item || pathsKey === "") return;
    let alive = true;
    const paths = pathsKey.split("\n").slice(0, 200);
    setPathCheckFailed(false);
    setPathCheckBusy(false);
    setPathStates(Object.fromEntries(paths.map((p) => [p, "checking" as PathState])));
    clipboardPathStatus(paths)
      .then((states) => {
        if (alive) {
          setPathStates(
            Object.fromEntries(
              paths.map((p, i) => [p, normalizePathState(states[i])]),
            ),
          );
        }
      })
      .catch((e) => {
        // 查询失败不阻塞详情，但也不能虚报：统一落到「未知」，操作按钮一律禁用。
        // 仅在文案上区分「后台繁忙」（配额已满），绝不把繁忙显示成文件丢失。
        if (alive) {
          setPathStates({});
          setPathCheckFailed(true);
          setPathCheckBusy(normalizeError(e).code === "SERVICE_OVERLOADED");
        }
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId, pathsKey]);

  return {
    item,
    setItem,
    htmlView,
    setHtmlView,
    codeView,
    setCodeView,
    lightbox,
    setLightbox,
    busy,
    setBusy,
    editingTitle,
    setEditingTitle,
    titleDraft,
    setTitleDraft,
    pathStates,
    pathCheckFailed,
    pathCheckBusy,
    ocr,
    setOcr,
    activeOcr,
  };
}

//! 从 ClipboardLiteViews.ImageView 拆出：截图组原图序列的状态与异步重建逻辑。
//!
//! 职责：序列条目 / 位置 / 总数 / 加载态、revision 代际守卫、组摘要变化后的有界重建、
//! 补下一页缩略图元数据、前后切换与方向键监听。
//! 本 hook 不渲染 DOM；原图 URL 加载仍由 `useLargeImage` 按当前条目自行守卫。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  clipboardGroupItemPosition,
  type ClipboardGroup,
  type ClipboardGroupItemPosition,
  type ClipboardGroupPage,
  type ClipboardItem,
} from "../../lib/bridge";
import { normalizeError } from "../../lib/errors";
import { useUiStore } from "../../store/useUiStore";
import { loadGroupPage } from "./ClipboardLiteViews.groupPage";
import { buildSequencePrefix } from "./ClipboardLiteViews.sequencePrefix";
import { useImageNavKeys } from "./ClipboardLiteViews.useImageNavKeys";
import {
  GROUP_LOAD_PAGE_LIMIT,
  GROUP_THUMB_LIMIT,
  mergeThumbs,
  type LiteImageSequence,
} from "./ClipboardLiteViews.helpers";

interface UseImageSequenceParams {
  item: ClipboardItem;
  sequence?: LiteImageSequence;
  liveGroup?: ClipboardGroup;
  /** 是否为当前最上层视图：下层视图不得抢键盘/弹层事件 */
  active?: boolean;
  onBack: () => void;
}

export interface ImageSequenceState {
  items: ClipboardItem[];
  index: number;
  total: number;
  loadingMore: boolean;
  loadError: string;
  notice: string;
  goBy: (delta: -1 | 1) => void;
  loadNextPage: () => Promise<void>;
}

export function useImageSequence({
  item,
  sequence,
  liveGroup,
  active = false,
  onBack,
}: UseImageSequenceParams): ImageSequenceState {
  const showToast = useUiStore((s) => s.showToast);
  const [items, setItems] = useState<ClipboardItem[]>(() =>
    sequence && sequence.items.length > 0 ? sequence.items : [item],
  );
  const [index, setIndex] = useState(() =>
    sequence ? Math.max(0, Math.min(sequence.index, sequence.items.length - 1)) : 0,
  );
  const [total, setTotal] = useState(() => Math.max(1, sequence?.total ?? 1));
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const pageSeq = useRef(0);
  /**
   * 当前有效 revision：初次来自打开时的截图组；组内容变化/分页刷新后更新。
   * 后续翻页必须与它比较，不能继续使用打开时冻结的 `sequence.revision`，
   * 否则 revision 一旦更新，每次翻页都会误判为变化并回到第一页。
   */
  const revisionRef = useRef(sequence?.revision ?? "");
  const current = items[index] ?? item;
  const currentId = current.id;

  // 卸载/返回后旧分页响应作废；原图加载由 useLargeImage 自己按条目守卫。
  useEffect(() => () => {
    pageSeq.current += 1;
  }, []);

  // 已加载序列变化时把位置钳制在有效范围（组内图片被删/分页刷新）。
  useEffect(() => {
    setIndex((prev) => Math.min(prev, Math.max(0, items.length - 1)));
  }, [items.length]);

  /**
   * revision 变化后的重建。核心规则是「按图片 ID 恢复身份」，不按旧序号回退：
   * 1) 当前图片仍在第一页 → 直接保持（位置可以变）；
   * 2) 否则走后端定位接口（clipboard_group_item_position，不走 groupPageCache）按 ID
   *    找回序位，按需顺序补页到该序位所在页（有界，最多 GROUP_LOAD_PAGE_LIMIT 页）；
   * 3) 图片已删除/移出本组 → 按旧序号 clamp 到新总数内选相邻图片，并给出明确提示；
   * 4) 组已删除（NotFound）→ 明确提示并退出组内预览；
   * 5) 超出查找上限 → 回到组首并明确提示。任何路径都不允许静默显示其他图片。
   * 定位与补页期间 revision 再次变化只整体重试一次；每次 await 后都做代际检查，
   * 旧请求一律不写任何 state。
   */
  const refreshSequence = useCallback(
    async (request: number, assumeGone = false) => {
      if (!sequence) return;
      const group = sequence.group;
      const stale = () => request !== pageSeq.current;
      /** 组已删除（NotFound）的统一出口：提示 + 退出组内预览。 */
      const leaveGroupGone = () => {
        showToast("截图组已删除，已退出预览", { kind: "info" });
        setLoadingMore(false);
        onBack();
      };
      const loadFirstPage = async (): Promise<ClipboardGroupPage> => {
        try {
          return await loadGroupPage(group, GROUP_THUMB_LIMIT, 0, true);
        } catch (e) {
          if (stale()) throw e;
          if (normalizeError(e).code === "NOT_FOUND") {
            leaveGroupGone();
            throw new Error("group-gone");
          }
          throw e;
        }
      };

      if (assumeGone) {
        // 组已从列表快照消失：分页缓存可能仍命中旧摘要（clearGroupPageCache 在父级
        // effect 中执行，晚于本 effect），不能靠第一页请求发现删除。定位接口不走
        // 缓存，NotFound 才是组删除的权威信号；仍存在则继续常规刷新兜底。
        try {
          await clipboardGroupItemPosition(group.id, currentId);
        } catch (e) {
          if (stale()) return;
          if (normalizeError(e).code === "NOT_FOUND") {
            leaveGroupGone();
            return;
          }
          throw e;
        }
        if (stale()) return;
      }

      let first = await loadFirstPage();
      if (stale()) return;
      if (first.items.length === 0) {
        setNotice("截图组图片已全部移除");
        setLoadingMore(false);
        onBack();
        return;
      }
      let revision = first.revision;
      const oldIndex = index;

      // ── 第 1 步：找回当前图片。第一页直接命中则无需定位接口；
      //    定位返回的 revision 与第一页不一致时整体重试一次，仍不一致按「未找到」处理。
      let loc: ClipboardGroupItemPosition | null = null;
      let retried = false;
      while (!first.items.some((entry) => entry.id === currentId)) {
        let probe: ClipboardGroupItemPosition;
        try {
          probe = await clipboardGroupItemPosition(group.id, currentId);
        } catch (e) {
          if (stale()) return;
          if (normalizeError(e).code === "NOT_FOUND") {
            leaveGroupGone();
            return;
          }
          throw e; // 其它错误交给调用方显示，绝不静默换图
        }
        if (stale()) return;
        if (probe.revision === revision) {
          loc = probe;
          break;
        }
        if (retried) {
          // 整体重试后仍不一致（内容变化过快）：按「未找到」降级，走相邻回退并提示。
          loc = { ...probe, found: false, index: null };
          break;
        }
        retried = true;
        first = await loadFirstPage();
        if (stale()) return;
        if (first.items.length === 0) {
          setNotice("截图组图片已全部移除");
          setLoadingMore(false);
          onBack();
          return;
        }
        revision = first.revision;
      }

      let nextItems: ClipboardItem[];
      let nextTotal: number;
      let nextIndex: number;
      let nextNotice: string;
      if (loc === null) {
        // 当前图片仍在第一页：位置可以变，身份不变。
        nextItems = first.items;
        nextTotal = Math.max(first.imageCount, nextItems.length, 1);
        nextIndex = Math.max(0, nextItems.findIndex((entry) => entry.id === currentId));
        nextNotice = "截图组内容已变化，已刷新";
      } else if (loc.found && loc.index !== null) {
        const p = loc.index;
        if (p >= GROUP_LOAD_PAGE_LIMIT * GROUP_THUMB_LIMIT) {
          // 超出有界查找能力：回到组首并明确提示（不允许静默显示其他图片）。
          nextItems = first.items;
          nextTotal = Math.max(loc.imageCount, 1);
          nextIndex = 0;
          nextNotice = `当前图片已移动到第 ${p + 1} 张，超出预载范围，已回到组首`;
        } else {
          const built = await buildSequencePrefix(
            group,
            revision,
            first.items,
            Math.max(loc.imageCount, first.imageCount),
            p,
            Math.floor(p / GROUP_THUMB_LIMIT),
            stale,
          );
          if (stale()) return;
          // 防御：无论按序位还是按 ID，最终都必须以「当前图片确实在前缀里」为准。
          const keep = built.items.findIndex((entry) => entry.id === currentId);
          nextItems = built.items;
          nextTotal = Math.max(loc.imageCount, built.total, 1);
          if (keep >= 0) {
            nextIndex = keep;
            nextNotice = "截图组内容已变化，已刷新";
          } else {
            // revision 在补页期间再次变化导致前缀截断：明确提示相邻回退，不静默。
            nextIndex = Math.max(0, nextItems.length - 1);
            nextNotice = "截图组内容再次变化，未能找回当前图片，已切换到相邻图片";
          }
        }
      } else {
        // 当前图片已被删除/移出本组：按旧序号 clamp 到新总数内选相邻图片。
        const imageCount = Math.max(0, loc.imageCount);
        const target = imageCount > 0 ? Math.min(oldIndex, imageCount - 1) : 0;
        const built = await buildSequencePrefix(
          group,
          revision,
          first.items,
          Math.max(loc.imageCount, first.imageCount),
          target,
          GROUP_LOAD_PAGE_LIMIT - 1,
          stale,
        );
        if (stale()) return;
        nextItems = built.items;
        nextTotal = Math.max(loc.imageCount, built.total, 1);
        nextIndex = Math.min(target, Math.max(0, nextItems.length - 1));
        nextNotice = retried
          ? "截图组内容变化过快，未能确认当前图片，已切换到相邻图片"
          : "截图组内容已变化，当前图片已不在截图组中，已切换到相邻图片";
      }

      if (stale()) return;
      revisionRef.current = revision;
      setItems(nextItems);
      setTotal(nextTotal);
      setIndex(nextIndex);
      setNotice(nextNotice);
      setLoadingMore(false);
      if (sequence.onReplace) {
        sequence.onReplace(nextItems, nextTotal, revision);
      } else if (nextItems.length > first.items.length) {
        sequence.onAppend(nextItems.slice(first.items.length));
      }
    },
    [sequence, currentId, index, onBack, showToast],
  );

  /**
   * 组摘要签名：预览期间组被删图/拆分/合并时，重新取第一页并校正当前位置；
   * 组从列表消失（liveGroup 变 undefined）同样触发一次刷新 —— 定位/分页接口会返回
   * NotFound，refreshSequence 据此提示并退出组内预览。只在变化时触发一次，不轮询。
   */
  const liveSignature = liveGroup
    ? `${liveGroup.updated_at}|${liveGroup.image_count}|${liveGroup.item_count}`
    : "";
  const liveSignatureRef = useRef(liveSignature);
  useEffect(() => {
    if (!sequence) return;
    const groupGone = !liveGroup && liveSignatureRef.current !== "";
    if (!groupGone && (!liveGroup || liveSignature === liveSignatureRef.current)) return;
    liveSignatureRef.current = liveSignature;
    const request = ++pageSeq.current;
    setLoadingMore(true);
    setLoadError("");
    void refreshSequence(request, groupGone).catch((e) => {
      if (request !== pageSeq.current) return;
      // 组删除的退出已在 refreshSequence 内完成，这里的 "group-gone" 哨兵不展示。
      if (e instanceof Error && e.message === "group-gone") return;
      setLoadError(normalizeError(e).message);
      setLoadingMore(false);
    });
    // 只在组摘要变化时刷新；currentId/index 由 refreshSequence 读取最新值，
    // 不能作为依赖，否则每次翻页都会重新触发刷新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveSignature, liveGroup]);

  /** 只补下一页缩略图元数据，不预加载任何原图。 */
  const loadNextPage = useCallback(async () => {
    if (!sequence || loadingMore || items.length >= total) return;
    const request = ++pageSeq.current;
    setLoadingMore(true);
    setLoadError("");
    try {
      const page = await loadGroupPage(sequence.group, GROUP_THUMB_LIMIT, items.length, true);
      if (request !== pageSeq.current) return;
      if (page.revision !== revisionRef.current) {
        // 组内容已变化：不同 revision 的页不能拼接。重建最新前缀并同步 revision，
        // 下一次翻页继续使用新 revision，不会反复回到第一页。
        await refreshSequence(request);
        return;
      }
      if (page.items.length === 0) {
        setTotal(Math.max(items.length, 1));
        setLoadError("组内没有更多可加载的图片");
        return;
      }
      const merged = mergeThumbs(items, page.items);
      revisionRef.current = page.revision;
      setItems(merged);
      setTotal(Math.max(page.imageCount, merged.length, 1));
      setIndex(Math.min(items.length, merged.length - 1));
      setNotice("");
      sequence.onAppend(page.items);
    } catch (e) {
      if (request !== pageSeq.current) return;
      setLoadError(normalizeError(e).message);
    } finally {
      if (request === pageSeq.current) setLoadingMore(false);
    }
  }, [sequence, loadingMore, items, total, refreshSequence]);

  const goBy = useCallback(
    (delta: -1 | 1) => {
      if (!sequence || total <= 1 || loadingMore) return;
      const target = index + delta;
      if (target < 0 || target >= total) return;
      setNotice("");
      if (target < items.length) {
        setIndex(target);
        return;
      }
      // 已到已加载前缀末尾：先补下一页，追加后落到目标位置。
      if (target === items.length) void loadNextPage();
    },
    [sequence, total, loadingMore, index, items.length, loadNextPage],
  );
  const goRef = useRef(goBy);
  goRef.current = goBy;

  const multi = !!sequence && total > 1;

  // 只在最上层注册方向键；输入框/文本域/组合输入中不拦截。
  useImageNavKeys(active, multi, goRef);

  return { items, index, total, loadingMore, loadError, notice, goBy, loadNextPage };
}

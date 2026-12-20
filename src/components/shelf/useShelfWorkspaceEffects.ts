import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { ShelfDropTarget, ShelfGroup, ShelfItem } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import type { GlobalSearchLocateIntent } from "../../store/useGlobalSearchStore";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import type { ShelfDropRoutingDeps } from "./useShelfDropRouting";

type ShowToast = ShelfDropRoutingDeps["showToast"];
type ShelfStoreState = ReturnType<ShelfDependencies["store"]["getState"]>;

export interface ShelfWorkspaceEffectsDeps {
  active: boolean;
  dependencies: ShelfDependencies;
  shelfStore: ShelfDependencies["store"];
  load: ShelfStoreState["load"];
  refreshMeta: ShelfStoreState["refreshMeta"];
  verifyExists: ShelfStoreState["verifyExists"];
  setFilter: ShelfStoreState["setFilter"];
  setDetail: ShelfStoreState["setDetail"];
  targetsOpen: boolean;
  setTargetsOpen: (open: boolean) => void;
  targetsDirty: boolean;
  setTargetsDirty: (dirty: boolean) => void;
  setLocatePending: (intent: GlobalSearchLocateIntent | null) => void;
  setLocateConfirm: (open: boolean) => void;
  setDragOver: (over: boolean) => void;
  savedScroll: { current: number };
  listRef: RefObject<HTMLDivElement | null>;
  closeCleanupPanel: () => void;
  dropTargetsRef: { current: ShelfDropTarget[] };
  detailId: string | null;
  items: ShelfItem[];
  loading: boolean;
  showToast: ShowToast;
  filter: ShelfStoreState["filter"];
  groups: ShelfGroup[];
}

/**
 * 暂存架数据与外部意图副作用：首次加载与存在性核对、目标管理视图滚动恢复、
 * 外部定位（含未保存表单确认）、详情单条兜底读取、目标管理透传入口、
 * 投递目标列表订阅、搜索草稿去抖与分区看板显示口径。
 */
export function useShelfWorkspaceEffects({
  active,
  dependencies,
  shelfStore,
  load,
  refreshMeta,
  verifyExists,
  setFilter,
  setDetail,
  targetsOpen,
  setTargetsOpen,
  targetsDirty,
  setTargetsDirty,
  setLocatePending,
  setLocateConfirm,
  setDragOver,
  savedScroll,
  listRef,
  closeCleanupPanel,
  dropTargetsRef,
  detailId,
  items,
  loading,
  showToast,
  filter,
  groups,
}: ShelfWorkspaceEffectsDeps) {
  // 初次进入：加载列表 + 分组/统计；随后批量核对引用存在性（当前一页）
  useEffect(() => {
    if (!active) return;
    void (async () => {
      await Promise.all([load(), refreshMeta()]);
      const ids = shelfStore
        .getState()
        .items.filter((i) => i.kind !== "link" && i.kind !== "text")
        .map((i) => i.id)
        .slice(0, 200);
      void verifyExists(ids);
    })();
  }, [active, load, refreshMeta, verifyExists, shelfStore]);

  useEffect(() => {
    if (targetsOpen) {
      savedScroll.current = listRef.current?.scrollTop ?? savedScroll.current;
      // 进入目标管理立刻退出拖入态：此视图不接收文件。
      setDragOver(false);
    } else {
      const top = savedScroll.current;
      const raf = requestAnimationFrame(() => {
        if (listRef.current) listRef.current.scrollTop = top;
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [targetsOpen]);

  const [pendingLocate, setPendingLocate] = useState<GlobalSearchLocateIntent | null>(null);
  useEffect(() => dependencies.locate.subscribe(setPendingLocate), [dependencies]);

  const locateRunSeq = useRef(0);
  const runLocate = useCallback(
    async (intent: GlobalSearchLocateIntent) => {
      const seq = ++locateRunSeq.current;
      // 复位全部筛选（不只搜索词）：目标条目可能被类型/分组/收藏筛选挡住。
      // 同时等列表按新筛选加载完成：load 会用服务端结果收敛 detailId，
      // 若提前 setDetail，旧筛选结果会把刚设置的详情清掉。
      const f = shelfStore.getState().filter;
      const needReset = f.search || f.kind !== "all" || f.group_id !== "all" || f.favorite_only;
      if (needReset) {
        await setFilter({ search: "", kind: "all", group_id: "all", favorite_only: false });
      } else {
        // 无条件拉一次权威列表：可能在途的旧 load 会清掉不在当前页的 detailId。
        await load();
      }
      if (seq !== locateRunSeq.current) return; // 只执行最新一次合法定位
      setDetail(intent.id);
    },
    [load, setFilter, setDetail],
  );

  useEffect(() => {
    if (!pendingLocate || pendingLocate.category !== "shelf") return;
    const intent = pendingLocate;
    dependencies.locate.consume();
    if (targetsOpen && targetsDirty) {
      // 先不切视图：等用户确认；意图放在本地，取消即丢弃。
      setLocatePending(intent);
      setLocateConfirm(true);
      return;
    }
    if (targetsOpen) {
      setTargetsOpen(false);
      setTargetsDirty(false);
    }
    void runLocate(intent);
  }, [pendingLocate, targetsOpen, targetsDirty, dependencies, runLocate]);

  // 目标不在当前一页（或列表加载失败）时，用单条读取兜底显示详情；
  // 只读一条，不为了定位加载全部历史。
  const [detailFallback, setDetailFallback] = useState<ShelfItem | null>(null);
  useEffect(() => {
    if (!detailId) {
      setDetailFallback(null);
      return;
    }
    if (items.some((i) => i.id === detailId)) {
      setDetailFallback(null);
      return;
    }
    if (loading) return;
    let alive = true;
    void dependencies.files
      .getItem(detailId)
      .then((item) => {
        if (alive) setDetailFallback(item);
      })
      .catch((e) => {
        if (!alive) return;
        setDetailFallback(null);
        showToast(`无法打开暂存条目：${errorMessage(e)}`, { kind: "error" });
        setDetail(null);
      });
    return () => {
      alive = false;
    };
  }, [detailId, items, loading, showToast, setDetail, dependencies]);

  // 胶囊「文件投递 → 管理」的一次性意图：进入本页后展开投递目标面板。
  // 意图由依赖装配订阅；预览为空的订阅，不会打开生产目标管理。
  useEffect(
    () =>
      dependencies.dropTargets.subscribeManageRequest(() => {
        if (!dependencies.dropTargets.editable) return;
        setTargetsOpen(true);
        closeCleanupPanel();
      }),
    [dependencies, closeCleanupPanel],
  );

  // 最近投递目标：批量栏打开「文件操作」时才读取，避免每个暂存架视图都多一次 IPC。
  // 预览使用演示目标，不读取生产 useDropTargetsStore。
  const [dropTargets, setDropTargets] = useState<ShelfDropTarget[]>([]);
  dropTargetsRef.current = dropTargets;
  const loadDropTargets = useCallback(async () => {
    try {
      setDropTargets(await dependencies.dropTargets.list());
    } catch {
      setDropTargets([]);
    }
  }, [dependencies]);

  // 进入目标管理视图时读取目标列表，原生拖入按坐标命中目标卡片。
  useEffect(() => {
    if (!targetsOpen) return;
    void loadDropTargets();
  }, [targetsOpen, loadDropTargets]);

  // 目标列表实时订阅：生产跟随 store，预览为演示目标；预览不读取生产目标列表。
  useEffect(() => dependencies.dropTargets.subscribe(setDropTargets), [dependencies]);

  // 搜索输入去抖：输入框保留即时草稿，避免受控值与 250ms 去抖互相拉扯。
  const [searchDraft, setSearchDraft] = useState(filter.search ?? "");
  useEffect(() => {
    setSearchDraft(filter.search ?? "");
  }, [filter.search]);

  /**
   * 默认「全部」视图按分区展示：
   * - 文件夹只留在「固定文件夹」区，不进入分区内容流；
   * - 类型/收藏/搜索筛选时退回扁平文件区，避免分区与筛选语义互相冲突；
   * - 已知分区即使为空也显示标题与计数；未知 group_id 归入「未分组」。
   * 拖入落点解析也要读同一份口径（见 `showGroupBoardRef`），避免「以为落在
   * 分区、实际按扁平列表兜底」。
   */
  const showGroupBoard =
    groups.length > 0 &&
    filter.group_id === "all" &&
    filter.kind === "all" &&
    !filter.favorite_only &&
    !searchDraft.trim();

  const searchTimer = useRef<number | null>(null);
  const onSearchInput = useCallback(
    (v: string) => {
      if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
      searchTimer.current = window.setTimeout(() => {
        searchTimer.current = null;
        void setFilter({ search: v });
      }, 250);
    },
    [setFilter],
  );

  // 卸载时回收待执行的去抖：面板切走后不再写 store 筛选（旧输入不会迟到落地）
  useEffect(
    () => () => {
      if (searchTimer.current !== null) {
        window.clearTimeout(searchTimer.current);
        searchTimer.current = null;
      }
    },
    [],
  );

  return {
    searchDraft,
    setSearchDraft,
    showGroupBoard,
    onSearchInput,
    runLocate,
    detailFallback,
    dropTargets,
    loadDropTargets,
  };
}
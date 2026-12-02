//! 工作空间项目上下文：**带代次的异步读写**（P0-03 / P1-02，2026-11-13）。
//!
//! ## 为什么单独成层
//! 原 `WorkspaceApp.loadProjectData()` 直接 `await` 三个请求后写组件状态。快速从
//! 项目 A 切到 B 时，A 的响应会覆盖 B 的界面；更糟的是「A 的写操作完成后再刷新
//! 列表」会把 A 的事项写进 B 的 state。这里把「当前项目」变成一份显式上下文：
//!
//! 1. **代次（generation）**：项目切换即 `gen++`；每个异步回调在落地前比对
//!    `gen === current` 且 `pid === currentProjectId`，过期响应直接丢弃（不 setState）。
//! 2. **项目归属**：写操作以**点击时**捕获的项目 ID 为目标，绝不读取最新
//!    `selectedId`；结果只回灌到同一项目，切走后不再触碰新项目 state。
//! 3. **状态隔离**：加载态/错误态按代次保存，切换项目立即清空，旧项目的失败
//!    不会污染新项目，也不会把新项目的数据清空。
//! 4. **写保护**：传入的事项/关联若属于其他项目，本轮操作直接拒绝（stale），
//!    避免「切换瞬间的残留点击」把 A 的数据写进 B。
//!
//! 前端防竞态不是后端约束的替代品：`workspace_*` 命令仍然按 projectId 归属读写，
//! 本层只保证 UI 不被过期响应污染。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { errorMessage } from "../lib/errors";
import {
  devProjectList,
  devProjectProbe,
  listTasks,
  workspaceInstanceGet,
  workspaceInstanceSave,
  workspaceItemDelete,
  workspaceItemList,
  workspaceItemSave,
  workspaceTaskLinkAdd,
  workspaceTaskLinkList,
  workspaceTaskUnlink,
  type DevGitInfo,
  type DevProject,
  type Task,
  type WorkspaceInstance,
  type WorkspaceItem,
  type WorkspaceItemStatus,
  type WorkspaceTaskLink,
} from "../lib/bridge";
import {
  parseWorkspaceLayout,
  withActiveModule,
  type WorkspaceLayoutConfig,
  type WorkspaceModuleId,
  type WorkspaceProfile,
} from "./workspaceProfiles";

export type WorkspaceLoadStatus = "idle" | "loading" | "ready" | "error";
/** 导航只依赖项目实例/布局；事项、任务关联失败不算导航配置失败。 */
export type WorkspaceNavLoadStatus = "loading" | "ready" | "error";
/** 读取失败来源：用于把错误文案归到真实的数据通道，而不是笼统归给导航。 */
export type WorkspaceLoadErrorSource = "instance" | "items" | "links" | "multiple";
/** 异步写操作结果：ok=已落地并同步 UI；stale=目标项目已切走（结果丢弃）；failed=真实失败。 */
export type WorkspaceActionResult = "ok" | "stale" | "failed";

/**
 * 错误归属：读取失败要占顶部横幅（整页没有数据，必须重试），写入失败只影响单次
 * 操作（详情走页面提示/Toast），两者混用会让「保存失败」被写成「读取失败」。
 */
export type WorkspaceErrorScope = "load" | "write";

interface ProjectContextState {
  projectId: string | null;
  status: WorkspaceLoadStatus;
  error: string | null;
  errorScope: WorkspaceErrorScope | null;
  /** 导航状态只看项目实例读取，不被事项/任务关联失败污染。 */
  navStatus: WorkspaceNavLoadStatus;
  navError: string | null;
  errorSource: WorkspaceLoadErrorSource | null;
  /** 三条读取通道各自的状态；概览/事项页按来源判断，不能拿总状态代替。 */
  instanceStatus: WorkspaceLoadStatus;
  itemsStatus: WorkspaceLoadStatus;
  linksStatus: WorkspaceLoadStatus;
  instanceError: string | null;
  itemsError: string | null;
  linksError: string | null;
  items: WorkspaceItem[];
  links: WorkspaceTaskLink[];
  instance: WorkspaceInstance | null;
}

const EMPTY: ProjectContextState = {
  projectId: null,
  status: "idle",
  error: null,
  errorScope: null,
  navStatus: "loading",
  navError: null,
  errorSource: null,
  instanceStatus: "idle",
  itemsStatus: "idle",
  linksStatus: "idle",
  instanceError: null,
  itemsError: null,
  linksError: null,
  items: [],
  links: [],
  instance: null,
};

export interface WorkspaceProjectContext {
  projectId: string | null;
  status: WorkspaceLoadStatus;
  /** 读取失败（整页无数据，需要重试）。写入失败不会出现在这里。 */
  error: string | null;
  /** 错误来源：项目实例/事项/任务关联；用于选择准确文案与恢复入口。 */
  errorSource: WorkspaceLoadErrorSource | null;
  /** 导航数据状态：只由项目实例读取结果决定。 */
  navStatus: WorkspaceNavLoadStatus;
  /** 导航错误（仅项目实例读取失败）；事项/任务关联失败时为 null。 */
  navError: string | null;
  /** 分来源状态：成功通道的数据会保留，不能被另一个通道的失败抹掉。 */
  instanceStatus: WorkspaceLoadStatus;
  itemsStatus: WorkspaceLoadStatus;
  linksStatus: WorkspaceLoadStatus;
  instanceError: string | null;
  itemsError: string | null;
  linksError: string | null;
  /** 最近一次写入失败的原因；操作级提示使用，不占顶部读取横幅。 */
  actionError: string | null;
  items: WorkspaceItem[];
  links: WorkspaceTaskLink[];
  instance: WorkspaceInstance | null;
  layout: WorkspaceLayoutConfig;
  /** `true` = 磁盘上的 layout_json 损坏/旧版本，已安全回退默认布局。 */
  layoutRepaired: boolean;
  reload: () => Promise<void>;
  /** 切换模块：只更新 activeModule，保留 moduleOrder/hiddenModules（旧实现传 "{}"）。 */
  saveModule: (module: WorkspaceModuleId) => Promise<WorkspaceActionResult>;
  /** 保存布局排序/显隐：与模块切换共用同一串行写链，只作用于捕获时的项目。 */
  saveLayout: (layout: WorkspaceLayoutConfig) => Promise<WorkspaceActionResult>;
  addItem: (input: { title: string; stage: string; parentId?: string | null }) => Promise<WorkspaceActionResult>;
  /** 完整工作项保存：新建不传 id/expectedRevision；更新必须带 item.id 与 expectedRevision。 */
  saveItem: (input: {
    id?: string | null;
    parentId?: string | null;
    title: string;
    stage?: string | null;
    status?: WorkspaceItemStatus | null;
    sortOrder?: number | null;
    metadataJson?: string | null;
    expectedRevision?: number | null;
  }) => Promise<WorkspaceActionResult>;
  /** 在既有工作项上做增量编辑；metadataJson 未传时保留原值（含未知键）。 */
  updateItem: (
    item: WorkspaceItem,
    patch: Partial<Pick<WorkspaceItem, "title" | "stage" | "status" | "parentId" | "sortOrder">>,
  ) => Promise<WorkspaceActionResult>;
  cycleItemStatus: (item: WorkspaceItem) => Promise<WorkspaceActionResult>;
  removeItem: (item: WorkspaceItem) => Promise<WorkspaceActionResult>;
  addTaskLink: (taskId: string) => Promise<WorkspaceActionResult>;
  removeTaskLink: (taskId: string) => Promise<WorkspaceActionResult>;
  /** 已落地到「上一个项目」的写操作提示（切走后不写入新项目，但如实告知）。 */
  lastStaleNotice: string | null;
  clearStaleNotice: () => void;
}

const ITEM_STATUSES: WorkspaceItemStatus[] = ["todo", "doing", "blocked", "done", "archived"];

type WorkspaceReadSource = Exclude<WorkspaceLoadErrorSource, "multiple">;

class WorkspaceReadFailure extends Error {
  readonly source: WorkspaceReadSource;
  readonly cause: unknown;

  constructor(source: WorkspaceReadSource, cause: unknown) {
    super(errorMessage(cause));
    this.name = "WorkspaceReadFailure";
    this.source = source;
    this.cause = cause;
  }
}

const READ_SOURCE_LABEL: Record<WorkspaceReadSource, string> = {
  instance: "项目实例",
  items: "事项",
  links: "任务关联",
};

function tagRead<T>(source: WorkspaceReadSource, promise: Promise<T>): Promise<T> {
  return promise.catch((cause: unknown) => {
    throw new WorkspaceReadFailure(source, cause);
  });
}

/**
 * 项目上下文 hook。
 *
 * @param projectId 当前选中的项目（null = 未选择）
 * @param profile   当前项目的 Profile（决定默认模块 / 布局解析）
 */
export function useWorkspaceProjectContext(
  projectId: string | null,
  profile: WorkspaceProfile,
): WorkspaceProjectContext {
  const [state, setState] = useState<ProjectContextState>(EMPTY);
  const [lastStaleNotice, setLastStaleNotice] = useState<string | null>(null);

  // 代次 + 当前项目：所有异步回调的落地判据。ref 而非 state，避免闭包读到旧值。
  const genRef = useRef(0);
  const projectRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const profileRef = useRef(profile);
  profileRef.current = profile;
  /** 最新落地状态：异步写操作读它，而不是渲染闭包（避免切换那一帧拿到旧项目布局）。 */
  const stateRef = useRef(state);
  stateRef.current = state;
  /** 模块保存串行链：同一项目的连续切换按点击顺序落库，最后一次点击生效。 */
  const moduleSaveChainRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isCurrent = useCallback((gen: number, pid: string) => {
    return mountedRef.current && genRef.current === gen && projectRef.current === pid;
  }, []);

  const loadInto = useCallback(
    async (pid: string, gen: number): Promise<void> => {
      type Outcome<T> =
        | { status: "pending" }
        | { status: "ready"; value: T }
        | { status: "error"; message: string };
      const outcomes: {
        instance: Outcome<{ instance: WorkspaceInstance }>;
        items: Outcome<{ items: WorkspaceItem[] }>;
        links: Outcome<{ links: WorkspaceTaskLink[] }>;
      } = {
        instance: { status: "pending" },
        items: { status: "pending" },
        links: { status: "pending" },
      };
      let pending = 3;

      const failureMessage = (source: WorkspaceReadSource, cause: unknown): string => {
        const detail = errorMessage(
          cause instanceof WorkspaceReadFailure ? cause.cause : cause,
        );
        return `${READ_SOURCE_LABEL[source]}读取失败：${detail}`;
      };

      /**
       * 三条通道各自落地，先成功的先保留；最终总状态再合并。
       * 这比 `Promise.all` 的快速失败更安全：事项成功不会因为任务关联失败被清空，
       * 实例失败也不会被写成事项失败，且每条错误只在对应通道出现。
       */
      const commit = () => {
        if (!isCurrent(gen, pid)) return;
        const failed = (["instance", "items", "links"] as const).filter(
          (source) => outcomes[source].status === "error",
        );
        const messages = failed.map((source) =>
          outcomes[source].status === "error" ? outcomes[source].message : "",
        );
        const error = messages.filter(Boolean).join("；") || null;
        const errorSource: WorkspaceLoadErrorSource | null =
          failed.length > 1 ? "multiple" : failed[0] ?? null;
        const instanceOutcome = outcomes.instance;
        const itemsOutcome = outcomes.items;
        const linksOutcome = outcomes.links;
        setState((s) => {
          const sameProject = s.projectId === pid;
          const instance =
            instanceOutcome.status === "ready"
              ? instanceOutcome.value.instance
              : sameProject
                ? s.instance
                : null;
          return {
            projectId: pid,
            status: failed.length > 0 ? "error" : pending > 0 ? "loading" : "ready",
            error,
            errorScope: error ? "load" : null,
            navStatus:
              instanceOutcome.status === "ready"
                ? "ready"
                : instanceOutcome.status === "error"
                  ? "error"
                  : "loading",
            navError:
              instanceOutcome.status === "error" ? instanceOutcome.message : null,
            errorSource,
            instanceStatus:
              instanceOutcome.status === "pending" ? "loading" : instanceOutcome.status,
            itemsStatus:
              itemsOutcome.status === "pending" ? "loading" : itemsOutcome.status,
            linksStatus:
              linksOutcome.status === "pending" ? "loading" : linksOutcome.status,
            instanceError:
              instanceOutcome.status === "error" ? instanceOutcome.message : null,
            itemsError: itemsOutcome.status === "error" ? itemsOutcome.message : null,
            linksError: linksOutcome.status === "error" ? linksOutcome.message : null,
            instance,
            items:
              itemsOutcome.status === "ready"
                ? itemsOutcome.value.items
                : sameProject
                  ? s.items
                  : [],
            links:
              linksOutcome.status === "ready"
                ? linksOutcome.value.links
                : sameProject
                  ? s.links
                  : [],
          };
        });
      };

      tagRead(
        "instance",
        workspaceInstanceGet(pid).then((payload) => {
          if (!payload || !payload.instance) throw new Error("项目实例返回为空");
          return payload;
        }),
      ).then(
        (payload) => {
          outcomes.instance = { status: "ready", value: payload };
          pending -= 1;
          commit();
        },
        (cause: unknown) => {
          outcomes.instance = { status: "error", message: failureMessage("instance", cause) };
          pending -= 1;
          commit();
        },
      );

      tagRead("items", workspaceItemList(pid)).then(
        (payload) => {
          outcomes.items = { status: "ready", value: payload };
          pending -= 1;
          commit();
        },
        (cause: unknown) => {
          outcomes.items = { status: "error", message: failureMessage("items", cause) };
          pending -= 1;
          commit();
        },
      );

      tagRead("links", workspaceTaskLinkList(pid)).then(
        (payload) => {
          outcomes.links = { status: "ready", value: payload };
          pending -= 1;
          commit();
        },
        (cause: unknown) => {
          outcomes.links = { status: "error", message: failureMessage("links", cause) };
          pending -= 1;
          commit();
        },
      );
    },
    [isCurrent],
  );

  // 项目切换：代次前进 + 立即清空（旧项目的内容不得短暂显示在新项目名下）
  useEffect(() => {
    projectRef.current = projectId;
    genRef.current += 1;
    const gen = genRef.current;
    setLastStaleNotice(null);
    if (!projectId) {
      setState(EMPTY);
      return;
    }
    setState({
      projectId,
      status: "loading",
      error: null,
      errorScope: null,
      navStatus: "loading",
      navError: null,
      errorSource: null,
      instanceStatus: "loading",
      itemsStatus: "loading",
      linksStatus: "loading",
      instanceError: null,
      itemsError: null,
      linksError: null,
      items: [],
      links: [],
      instance: null,
    });
    void loadInto(projectId, gen);
  }, [projectId, loadInto]);

  // 只接受属于当前代次的写入结果：过期结果不刷新、不报错、不触碰新项目
  const commitRefresh = useCallback(
    async (pid: string, gen: number, parts: { items?: boolean; links?: boolean }) => {
      const itemPromise = parts.items ? tagRead("items", workspaceItemList(pid)) : null;
      const linkPromise = parts.links ? tagRead("links", workspaceTaskLinkList(pid)) : null;
      const [itemResult, linkResult] = await Promise.allSettled([itemPromise, linkPromise]);
      if (!isCurrent(gen, pid)) return;
      const itemError =
        itemResult.status === "rejected"
          ? `事项读取失败：${errorMessage(
              itemResult.reason instanceof WorkspaceReadFailure
                ? itemResult.reason.cause
                : itemResult.reason,
            )}`
          : null;
      const linkError =
        linkResult.status === "rejected"
          ? `任务关联读取失败：${errorMessage(
              linkResult.reason instanceof WorkspaceReadFailure
                ? linkResult.reason.cause
                : linkResult.reason,
            )}`
          : null;
      setState((s) => {
        if (s.projectId !== pid) return s;
        const items = itemResult.status === "fulfilled" && itemResult.value
          ? itemResult.value.items
          : s.items;
        const links = linkResult.status === "fulfilled" && linkResult.value
          ? linkResult.value.links
          : s.links;
        const error = [itemError, linkError].filter(Boolean).join("；") || null;
        return {
          ...s,
          items,
          links,
          itemsStatus: parts.items
            ? itemError
              ? "error"
              : "ready"
            : s.itemsStatus,
          linksStatus: parts.links
            ? linkError
              ? "error"
              : "ready"
            : s.linksStatus,
          itemsError: parts.items ? itemError : s.itemsError,
          linksError: parts.links ? linkError : s.linksError,
          ...(error
            ? {
                error,
                errorSource:
                  itemError && linkError
                    ? "multiple"
                    : itemError
                      ? "items"
                      : "links",
                errorScope: "load" as const,
                status: "error" as const,
              }
            : {}),
        };
      });
    },
    [isCurrent],
  );

  /** 写操作统一入口：目标项目/代次在调用瞬间捕获，之后切换不会改写新项目。 */
  const runWrite = useCallback(
    async (
      label: string,
      pid: string,
      gen: number,
      fn: () => Promise<unknown>,
      refresh: { items?: boolean; links?: boolean },
    ): Promise<WorkspaceActionResult> => {
      if (!isCurrent(gen, pid)) return "stale";
      try {
        await fn();
      } catch (e) {
        if (!isCurrent(gen, pid)) {
          // 写入本身可能已落库：如实提示「结果未回显」，绝不假装成功
          setLastStaleNotice(`${label}已在原项目执行，当前项目界面不更新`);
          return "stale";
        }
        setState((s) => (s.projectId === pid ? { ...s, error: errorMessage(e), errorScope: "write" } : s));
        return "failed";
      }
      if (!isCurrent(gen, pid)) {
        setLastStaleNotice(`${label}已写入原项目；已切换到其他项目，结果不再回显`);
        return "stale";
      }
      // 写成功后清掉上一次写失败：读取错误（整页无数据）保持不动，直到重新读取成功。
      setState((s) =>
        s.projectId === pid && s.errorScope === "write" ? { ...s, error: null, errorScope: null } : s,
      );
      await commitRefresh(pid, gen, refresh);
      return "ok";
    },
    [commitRefresh, isCurrent],
  );

  const snapshot = useCallback(() => {
    const pid = projectRef.current;
    const gen = genRef.current;
    return { pid, gen };
  }, []);

  const reload = useCallback(async () => {
    const { pid, gen } = snapshot();
    if (!pid) return;
    setState((s) =>
      s.projectId === pid
        ? {
            ...s,
            status: "loading",
            error: null,
            errorScope: null,
            navStatus: s.instance ? "ready" : "loading",
            navError: null,
            instanceStatus: "loading",
            itemsStatus: "loading",
            linksStatus: "loading",
            instanceError: null,
            itemsError: null,
            linksError: null,
          }
        : s,
    );
    await loadInto(pid, gen);
  }, [loadInto, snapshot]);

  const saveModule = useCallback(
    async (module: WorkspaceModuleId): Promise<WorkspaceActionResult> => {
      const { pid, gen } = snapshot();
      if (!pid) return "stale";

      const run = async (): Promise<WorkspaceActionResult> => {
        // 只使用**该项目自己**的布局。项目切换那一帧 stateRef 可能还是旧项目：
        // 此时重新读服务端实例，绝不把 A 的布局写进 B。
        // 注意 `instance?.layoutJson` 在实例为空时是 undefined，必须归一成 null，
        // 否则实例读取失败的导航错误态下会跳过重读，永远无法恢复。
        let layoutJson =
          stateRef.current.projectId === pid
            ? (stateRef.current.instance?.layoutJson ?? null)
            : null;
        if (layoutJson === null) {
          try {
            const fetched = await workspaceInstanceGet(pid);
            if (!isCurrent(gen, pid)) return "stale";
            if (!fetched || !fetched.instance) throw new Error("项目实例返回为空");
            layoutJson = fetched.instance.layoutJson;
            if (stateRef.current.projectId === pid) {
              stateRef.current = { ...stateRef.current, instance: fetched.instance };
            }
            setState((s) => {
              if (s.projectId !== pid) return s;
              const next: ProjectContextState = {
                ...s,
                instance: fetched.instance,
                // 实例已重新读到：导航重新可用。只清除归因于实例的旧读取错误，
                // 事项/任务关联的错误（errorSource 非 instance）原样保留。
                navStatus: "ready",
                navError: null,
              };
              if (s.errorScope === "load" && s.errorSource === "instance") {
                next.error = null;
                next.errorScope = null;
                next.errorSource = null;
              } else if (
                s.errorScope === "load" &&
                s.errorSource === "multiple" &&
                (s.itemsError || s.linksError)
              ) {
                // 实例恢复后按剩余通道重算错误，不能把仍在失败的事项/关联顺手清掉，
                // 也不能继续用 multiple 冒充仍有实例错误。
                next.error = [s.itemsError, s.linksError].filter(Boolean).join("；") || null;
                next.errorScope = next.error ? "load" : null;
                next.errorSource = s.itemsError && s.linksError
                  ? "multiple"
                  : s.itemsError
                    ? "items"
                    : s.linksError
                      ? "links"
                      : null;
              } else if (
                s.errorScope === "load" &&
                s.errorSource === "multiple" &&
                !s.itemsError &&
                !s.linksError
              ) {
                next.error = null;
                next.errorScope = null;
                next.errorSource = null;
              }
              return next;
            });
          } catch (e) {
            if (!isCurrent(gen, pid)) return "stale";
            const message = `项目实例读取失败：${errorMessage(e)}`;
            setState((s) =>
              s.projectId === pid
                ? {
                    ...s,
                    error: message,
                    errorScope: "load",
                    errorSource: "instance",
                    navStatus: "error",
                    navError: message,
                  }
                : s,
            );
            return "failed";
          }
        }
        const layout = parseWorkspaceLayout(layoutJson, profileRef.current).layout;
        const next = withActiveModule(layout, module);
        return runWrite(
          "模块切换",
          pid,
          gen,
          async () => {
            const saved = await workspaceInstanceSave({
              projectId: pid,
              activeModule: module,
              // 保留既有布局：只替换 activeModule，不再传 "{}"
              layoutJson: JSON.stringify(next),
            });
            if (!isCurrent(gen, pid)) return;
            if (!saved || !saved.instance) throw new Error("项目实例保存失败：返回为空");
            // 串行链里的下一次 saveModule 会立刻读 stateRef：同步更新，不等渲染。
            stateRef.current = { ...stateRef.current, instance: saved.instance };
            setState((s) => (s.projectId === pid ? { ...s, instance: saved.instance } : s));
          },
          {},
        );
      };

      // 串行执行：连续点击 A→B 时后一次读到前一次落库的布局，最终 activeModule
      // 是用户最后一次选择，且 moduleOrder/hiddenModules 不会被旧值覆盖。
      const queued = moduleSaveChainRef.current.then(run, run);
      moduleSaveChainRef.current = queued.then(
        () => undefined,
        () => undefined,
      );
      return queued;
    },
    [isCurrent, runWrite, snapshot],
  );

  const saveLayout = useCallback(
    async (nextLayout: WorkspaceLayoutConfig): Promise<WorkspaceActionResult> => {
      const { pid, gen } = snapshot();
      if (!pid) return "stale";
      const run = async (): Promise<WorkspaceActionResult> => {
        // 布局是用户偏好，不是可信输入：保存前按 Profile 再解析一遍，剔除非法/重复模块。
        const parsed = parseWorkspaceLayout(JSON.stringify(nextLayout), profileRef.current).layout;
        const active = parsed.hiddenModules.includes(parsed.activeModule)
          ? "overview"
          : parsed.activeModule;
        const layout: WorkspaceLayoutConfig = { ...parsed, activeModule: active };
        return runWrite(
          "布局保存",
          pid,
          gen,
          async () => {
            const saved = await workspaceInstanceSave({
              projectId: pid,
              activeModule: active,
              layoutJson: JSON.stringify(layout),
            });
            if (!isCurrent(gen, pid)) return;
            if (!saved || !saved.instance) throw new Error("项目布局保存失败：返回为空");
            // 与 saveModule 共用串行链：同步写入 ref，下一次保存立即读到新布局。
            stateRef.current = { ...stateRef.current, instance: saved.instance };
            setState((s) => (s.projectId === pid ? { ...s, instance: saved.instance } : s));
          },
          {},
        );
      };
      // 与 saveModule 同一条串行链：连续排序/显隐/切换时后一次读到前一次落库结果。
      const queued = moduleSaveChainRef.current.then(run, run);
      moduleSaveChainRef.current = queued.then(
        () => undefined,
        () => undefined,
      );
      return queued;
    },
    [isCurrent, runWrite, snapshot],
  );

  const saveItem = useCallback(
    async (input: {
      id?: string | null;
      parentId?: string | null;
      title: string;
      stage?: string | null;
      status?: WorkspaceItemStatus | null;
      sortOrder?: number | null;
      metadataJson?: string | null;
      expectedRevision?: number | null;
    }): Promise<WorkspaceActionResult> => {
      const { pid, gen } = snapshot();
      const title = input.title.trim();
      if (!pid || !title) return "stale";
      const current =
        stateRef.current.projectId === pid && input.id
          ? stateRef.current.items.find((item) => item.id === input.id)
          : null;
      return runWrite(
        input.id ? "更新事项" : "添加事项",
        pid,
        gen,
        async () => {
          if (input.id) {
            // 更新必须同时带 id 与 expectedRevision；不能把 revision 冲突静默吞掉。
            if (!current || current.projectId !== pid) throw new Error("目标事项已不在当前项目，请重新加载");
            if (input.expectedRevision === null || input.expectedRevision === undefined) {
              throw new Error("更新事项必须携带 expectedRevision");
            }
          }
          if (input.parentId) {
            if (input.parentId === input.id) throw new Error("事项不能以自己作为父项");
            const parent = stateRef.current.items.find((item) => item.id === input.parentId);
            if (!parent || parent.projectId !== pid) throw new Error("父事项不属于当前项目");
          }
          const sortOrder =
            input.sortOrder ??
            current?.sortOrder ??
            (stateRef.current.projectId === pid ? stateRef.current.items.length : 0);
          await workspaceItemSave({
            id: input.id ?? null,
            projectId: pid,
            parentId: input.parentId ?? null,
            title,
            stage: input.stage ?? current?.stage ?? null,
            status: input.status ?? current?.status ?? "todo",
            sortOrder,
            metadataJson: input.metadataJson ?? current?.metadataJson ?? "{}",
            expectedRevision: input.id ? (input.expectedRevision ?? null) : null,
          });
        },
        { items: true },
      );
    },
    [runWrite, snapshot],
  );

  const updateItem = useCallback(
    async (
      item: WorkspaceItem,
      patch: Partial<Pick<WorkspaceItem, "title" | "stage" | "status" | "parentId" | "sortOrder">>,
    ): Promise<WorkspaceActionResult> => {
      if (item.projectId !== projectRef.current) return "stale";
      return saveItem({
        id: item.id,
        parentId: patch.parentId !== undefined ? patch.parentId : item.parentId,
        title: patch.title ?? item.title,
        stage: patch.stage !== undefined ? patch.stage : item.stage,
        status: patch.status ?? item.status,
        sortOrder: patch.sortOrder ?? item.sortOrder,
        // 不传新 metadataJson 时由 saveItem 沿用原值，保留未知键。
        metadataJson: item.metadataJson,
        expectedRevision: item.revision ?? 0,
      });
    },
    [saveItem],
  );

  const addItem = useCallback(
    async (input: { title: string; stage: string; parentId?: string | null }): Promise<WorkspaceActionResult> => {
      return saveItem({
        title: input.title,
        stage: input.stage,
        parentId: input.parentId ?? null,
        status: "todo",
      });
    },
    [saveItem],
  );

  const cycleItemStatus = useCallback(
    async (item: WorkspaceItem): Promise<WorkspaceActionResult> => {
      const { pid, gen } = snapshot();
      // 归属校验：切换瞬间的残留点击不得把 A 的事项写到 B
      if (!pid || item.projectId !== pid) return "stale";
      const idx = ITEM_STATUSES.indexOf(item.status);
      const next = ITEM_STATUSES[(idx + 1) % ITEM_STATUSES.length];
      return runWrite(
        "修改事项状态",
        pid,
        gen,
        async () => {
          await workspaceItemSave({
            id: item.id,
            projectId: pid,
            parentId: item.parentId,
            title: item.title,
            stage: item.stage || null,
            status: next,
            sortOrder: item.sortOrder,
            metadataJson: item.metadataJson,
            expectedRevision: item.revision ?? 0,
          });
        },
        { items: true },
      );
    },
    [runWrite, snapshot],
  );

  const removeItem = useCallback(
    async (item: WorkspaceItem): Promise<WorkspaceActionResult> => {
      const { pid, gen } = snapshot();
      if (!pid || item.projectId !== pid) return "stale";
      return runWrite("删除事项", pid, gen, () => workspaceItemDelete(item.id), { items: true });
    },
    [runWrite, snapshot],
  );

  const addTaskLink = useCallback(
    async (taskId: string): Promise<WorkspaceActionResult> => {
      const { pid, gen } = snapshot();
      if (!pid || !taskId) return "stale";
      return runWrite("关联任务", pid, gen, () => workspaceTaskLinkAdd(pid, taskId), { links: true });
    },
    [runWrite, snapshot],
  );

  const removeTaskLink = useCallback(
    async (taskId: string): Promise<WorkspaceActionResult> => {
      const { pid, gen } = snapshot();
      if (!pid || !taskId) return "stale";
      return runWrite("取消关联", pid, gen, () => workspaceTaskUnlink(pid, taskId), { links: true });
    },
    [runWrite, snapshot],
  );

  const layoutInfo = useMemo(
    () => parseWorkspaceLayout(state.instance?.layoutJson, profile),
    [state.instance?.layoutJson, profile],
  );

  return {
    projectId: state.projectId,
    status: state.status,
    // 顶部横幅只认读取失败：写失败不该被写成「读取项目数据失败」。
    error: state.errorScope === "write" ? null : state.error,
    errorSource: state.errorScope === "write" ? null : state.errorSource,
    navStatus: state.navStatus,
    navError: state.navError,
    instanceStatus: state.instanceStatus,
    itemsStatus: state.itemsStatus,
    linksStatus: state.linksStatus,
    instanceError: state.instanceError,
    itemsError: state.itemsError,
    linksError: state.linksError,
    actionError: state.errorScope === "write" ? state.error : null,
    items: state.items,
    links: state.links,
    instance: state.instance,
    layout: layoutInfo.layout,
    layoutRepaired: layoutInfo.repaired,
    reload,
    saveModule,
    saveLayout,
    addItem,
    saveItem,
    updateItem,
    cycleItemStatus,
    removeItem,
    addTaskLink,
    removeTaskLink,
    lastStaleNotice,
    clearStaleNotice: () => setLastStaleNotice(null),
  };
}

// ── 开发项目上下文（P1-02 7.3：Git 探测必须用开发项目根目录）──────────────

export type DevContextStatus = "idle" | "loading" | "ready" | "missing" | "error";

export interface WorkspaceDevContext {
  status: DevContextStatus;
  devProject: DevProject | null;
  probe: DevGitInfo | null;
  error: string | null;
  /** 失效原因（未关联 / 登记已删除 / 目录失效 / 非 Git），用于 UI 如实展示。 */
  reason: string | null;
  refresh: () => Promise<void>;
}

/**
 * 按 **dev_projects 登记的 rootPath** 探测 Git：工作空间自己的 rootPath 是
 * 「项目工作目录」，与开发仓库目录是两个概念，不能混用（旧实现直接拿
 * `selected.rootPath` 探测，非 Git 的工作目录会永远显示 not_a_repo）。
 */
export function useWorkspaceDevContext(devProjectId: string | null): WorkspaceDevContext {
  const [state, setState] = useState<{
    status: DevContextStatus;
    devProject: DevProject | null;
    probe: DevGitInfo | null;
    error: string | null;
    reason: string | null;
  }>({ status: "idle", devProject: null, probe: null, error: null, reason: null });
  const genRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async (id: string | null) => {
    genRef.current += 1;
    const gen = genRef.current;
    const current = () => mountedRef.current && genRef.current === gen;
    if (!id) {
      setState({ status: "idle", devProject: null, probe: null, error: null, reason: null });
      return;
    }
    setState({ status: "loading", devProject: null, probe: null, error: null, reason: null });
    try {
      const list = await devProjectList();
      if (!current()) return;
      const dev = list.projects.find((p) => p.id === id) ?? null;
      if (!dev) {
        setState({
          status: "missing",
          devProject: null,
          probe: null,
          error: null,
          reason: "关联的开发项目已不存在，请在设置页重新关联",
        });
        return;
      }
      if (!dev.exists) {
        setState({
          status: "missing",
          devProject: dev,
          probe: null,
          error: null,
          reason: "开发项目根目录不存在（可能被移动或删除），Git 探测已跳过",
        });
        return;
      }
      const probe = await devProjectProbe(dev.rootPath);
      if (!current()) return;
      setState({ status: "ready", devProject: dev, probe, error: null, reason: null });
    } catch (e) {
      if (!current()) return;
      setState({ status: "error", devProject: null, probe: null, error: errorMessage(e), reason: null });
    }
  }, []);

  useEffect(() => {
    void load(devProjectId);
  }, [devProjectId, load]);

  return {
    ...state,
    refresh: () => load(devProjectId),
  };
}

// ── 任务选择（P1-02 7.2：待办 + 已完成、按需搜索、有界分页）───────────────

export const TASK_PICKER_PAGE_SIZE = 40;
export const TASK_PICKER_MAX_LIMIT = 200;
const TASK_SEARCH_DEBOUNCE_MS = 220;

export type TaskPickerStatus = "all" | "pending" | "completed";

export interface TaskPickerState {
  tasks: Task[];
  loading: boolean;
  error: string | null;
  query: string;
  setQuery: (q: string) => void;
  status: TaskPickerStatus;
  setStatus: (s: TaskPickerStatus) => void;
  limit: number;
  /** 本页之后服务端是否可能还有数据（按**服务端返回条数**判断，不是过滤后的可显示条数）。 */
  canLoadMore: boolean;
  /** 已经到达 200 条查询窗口上限：只能靠搜索缩小范围，必须明确告知用户。 */
  atWindowLimit: boolean;
  loadMore: () => void;
  reload: () => void;
}

/**
 * 「可关联任务」选择器：默认只取 40 条，搜索/加载更多按需扩大（后端上限 200）。
 *
 * 不一次拉全量历史：`list_tasks` 支持 status/search/limit，本 hook 只消费这三个
 * 参数；切换查询或状态时重置窗口，避免把旧查询的结果混进新查询。
 */
export function useWorkspaceTaskPicker(enabled: boolean, linkedIds: string[]): TaskPickerState {
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [status, setStatus] = useState<TaskPickerStatus>("all");
  const [limit, setLimit] = useState(TASK_PICKER_PAGE_SIZE);
  const [tasks, setTasks] = useState<Task[]>([]);
  /** 服务端**过滤前**返回的条数：canLoadMore 的唯一依据。 */
  const [serverCount, setServerCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const genRef = useRef(0);

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query.trim()), TASK_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [query]);

  // 新查询/新状态：重置分页窗口
  useEffect(() => {
    setLimit(TASK_PICKER_PAGE_SIZE);
  }, [debounced, status]);

  const linkedKey = linkedIds.join(",");

  useEffect(() => {
    if (!enabled) return;
    genRef.current += 1;
    const gen = genRef.current;
    let cancelled = false;
    setLoading(true);
    setError(null);
    // 在途期间旧的计数不再可信：先清零，避免用上一页/上一查询的条数判断加载更多。
    setServerCount(0);
    void listTasks({
      status,
      search: debounced || undefined,
      limit,
      sort: "created",
    })
      .then((list) => {
        if (cancelled || genRef.current !== gen) return;
        // 服务端窗口条数（过滤已关联之前）：40 条里已关联 39 条，仍可能有下一页。
        setServerCount(list.length);
        const linked = new Set(linkedKey ? linkedKey.split(",") : []);
        setTasks(list.filter((t) => !linked.has(t.id)));
        setLoading(false);
      })
      .catch((e) => {
        if (cancelled || genRef.current !== gen) return;
        setTasks([]);
        setServerCount(0);
        setError(errorMessage(e));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, debounced, status, limit, linkedKey, tick]);

  // 只有「服务端返回满一页」才可能还有下一页；用可显示条数会让「本页大部分已关联」
  // 误判为没有更多（P1-B 根因）。200 是后端 list_tasks 的硬上限。
  const canLoadMore = serverCount >= limit && limit < TASK_PICKER_MAX_LIMIT;
  const atWindowLimit = limit >= TASK_PICKER_MAX_LIMIT && serverCount >= TASK_PICKER_MAX_LIMIT;

  return {
    tasks,
    loading,
    error,
    query,
    setQuery,
    status,
    setStatus,
    limit,
    canLoadMore,
    atWindowLimit,
    loadMore: () => setLimit((l) => Math.min(TASK_PICKER_MAX_LIMIT, l + TASK_PICKER_PAGE_SIZE)),
    reload: () => setTick((t) => t + 1),
  };
}

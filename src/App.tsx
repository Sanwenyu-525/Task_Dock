import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useSettingsStore } from "./store/useSettingsStore";
import { useTasksStore } from "./store/useTasksStore";
import { useAgentsStore, scheduleAgentRefresh } from "./store/useAgentsStore";
import {
  useActionsStore,
  scheduleActionsRefresh,
  cancelActionsRefresh,
  shouldRefreshActions,
} from "./store/useActionsStore";
import { useUiStore, type Tab } from "./store/useUiStore";
import { useNavigationStore } from "./store/useNavigationStore";
import { ensureAgentOperationSync } from "./store/useAgentOperationsStore";
import {
  ensureAgentOperationBusinessRefresh,
  disposeAgentOperationBusinessRefresh,
} from "./lib/agentOperationRefresh";
import { useEdgeSnap, useWindowPersistence } from "./hooks/useEdgeSnap";
import { useHotkeysRuntime } from "./store/useHotkeysStore";
import { initializeCrossTabModules, disposeCrossTabModules } from "./lib/crossTab/initialize";
import Toast from "./components/Toast";
import TooltipLayer from "./components/ui/TooltipLayer";
import SnapOverlay from "./components/SnapOverlay";
import { reportError } from "./lib/errorReport";
import CapsuleDock from "./components/capsule/CapsuleDock";
import WidgetDesktopBridge from "./components/widgets/WidgetDesktopBridge";
import { useEdgeTabMenuActions } from "./hooks/useEdgeTabMenuActions";
import { useEdgeSnapStore } from "./store/useEdgeSnapStore";
import { isCapsuleMode } from "./lib/edgeSnap";
import { resolveWindowMode } from "./lib/windowMode";
import { useCapsuleHostLifecycle } from "./hooks/useCapsuleHostLifecycle";
import { openWorkbenchTarget } from "./components/capsule/actions";
import { createSubscriptionScope } from "./lib/subscriptions";
import { setWindowEscapeHandler } from "./lib/overlayStack";
import {
  notifyUiReady,
  normalizeAgentChangedPayload,
  onAgentChanged,
  onAppReady,
  onFocusQuickAdd,
  onModeChanged,
  onNotification,
  onNotificationNavigate,
  onQuickCaptureCreated,
  onReminderFired,
  onReminderSnoozed,
  onSettingsChanged,
  onSnapFormChanged,
  onThemeChanged,
  onWorkbenchStartupFailed,
  undoSnooze,
  fetchTask,
} from "./lib/bridge";
import { onActionsDataInvalidated } from "./lib/actionDataEvents";
import { useCaptureStore } from "./store/useCaptureStore";
import { viewTaskFromQuickCapture } from "./lib/quickCaptureLocate";
import { useAudioNotifications } from "./lib/audioNotification";
import { useLocale } from "./hooks/useLocale";
import { installTaskActions, uninstallTaskActions } from "./lib/crossTab/modules/tasks";
import { bootReady, bootStage } from "./boot/bootProtocol";

export default function App() {
  const { t } = useLocale();
  // 统一音频通知服务：主窗口唯一调度所有者（Agent/任务/日程 → 提示音 + TTS）。
  useAudioNotifications();
  const settings = useSettingsStore((s) => s.settings);
  const settingsLoadError = useSettingsStore((s) => s.loadError);
  const materialInfo = useSettingsStore((s) => s.materialInfo);
  const loadSettings = useSettingsStore((s) => s.load);
  const syncExternal = useSettingsStore((s) => s.syncExternal);
  const refreshTasks = useTasksStore((s) => s.refresh);
  const loadAgents = useAgentsStore((s) => s.load);
  const loadNavLinks = useNavigationStore((s) => s.loadTaskLinks);
  const loadNavTargets = useNavigationStore((s) => s.loadTargets);
  const loadActions = useActionsStore((s) => s.load);

  // 显示模式是外壳唯一的视图判据：非法/缺失值必须在渲染前收敛，否则三个
  // `.view-slot` 可能同时不是 active（只剩标题栏与窗口背景的空白窗口）。
  const mode = resolveWindowMode(settings?.mode);
  // 设置就绪门：`mode` 与 `navigation_layout` 都来自设置。设置未到达前不挂载任何
  // 模式视图（只渲染中性占位），避免「先显示默认完整面板与默认导航、再跳到真实
  // 配置」的启动闪烁；读取失败时由占位提供原因与重试入口，不会永久空白。
  const settingsReady = settings !== null;
  // 设置未加载完成前**不启用**贴边吸附：否则启动瞬间会按默认值 true 生效，
  // 可能把窗口滑出屏幕（并把该位置持久化），随后又因设置到达而停用。
  const snapEnabled = settings?.snap_enabled === true;
  // 吸附视觉层（候选提示 / 停靠细线）：引擎把 phase 写入 store。
  // 停靠期（docked-*）：窗口被 Win32 区域裁成分类胶囊（轨道 / 轨道+面板），
  // 主界面整块隐藏，只渲染 CapsuleDock —— 避免"看不见但可聚焦"的残留控件。
  const snapPhase = useEdgeSnapStore((s) => s.phase);
  // 胶囊模式只看停靠相位（不看 edge）：停靠期 Win32 仍可能裁成轨道，缺边时若
  // 回退显示主界面，完整工作区控件就会落进翼片区域（右侧只露一条翼片却带着
  // 开关/隐藏图标/页面文字）。缺边是瞬时不一致态，宁可不渲染任何内容。
  const capsuleMode = isCapsuleMode(snapPhase);
  // 用**实际生效**的材质上 class：原生 Mica/Acrylic 回退 solid 时，
  // 界面必须跟随降级，不能继续渲染半透明表面（v0.5 缺陷修复）。
  const material = materialInfo?.resolved ?? settings?.material ?? "solid";

  useEdgeSnap(snapEnabled);
  useWindowPersistence();

  useCapsuleHostLifecycle();

  // 跨 Tab 动作表 / 事件总线：不同 WebView 的 JS 模块状态互相隔离，
  // 主窗口也必须各自完成注册，否则工作篮里的「创建任务」等动作在这里不可用。
  useEffect(() => {
    initializeCrossTabModules();
    return () => disposeCrossTabModules();
  }, []);

  // 启动显示门：后端在「上次退出为停靠态」时先把窗口裁成 1×1 空白区域再 show，
  // 避免先露出完整主窗口再缩成胶囊。停靠恢复由 `useEdgeSnap` 在区域生效后放行；
  // 未启用吸附时这里直接放行（无恢复可等）。
  useEffect(() => {
    if (settings === null) return;
    if (snapEnabled) return;
    void notifyUiReady().catch(() => {});
  }, [settings, snapEnabled]);

  useEffect(() => {
    // 启动加载失败必须可见：设置读取失败会决定主题/导航等基础状态，给出重试入口；
    // 任务/导航读取失败由各自 store 的错误状态在对应面板展示（不在启动阶段刷 Toast）。
    void Promise.resolve(loadSettings()).catch((e) =>
      reportError(e, { operation: "读取设置", retry: () => loadSettings() }),
    );
    void refreshTasks();
    void loadAgents();
    void loadNavLinks();
    void loadNavTargets();
    // Agent 操作可视化：全应用唯一的事件监听 + 可见期低频游标同步。
    // 页面组件不得各自监听事件或轮询。
    ensureAgentOperationSync();
    // CLI / REST / 文件导入不发 planning-changed：由操作终态驱动业务刷新。
    ensureAgentOperationBusinessRefresh();
    return disposeAgentOperationBusinessRefresh;
  }, [loadSettings, refreshTasks, loadAgents, loadNavLinks, loadNavTargets]);

  // 启动协议 ready 信号（tmp/acceptance/startup-experience-v1/BOOT_PROTOCOL.md §3）：
  // 设置落定即 React 接管 —— 成功 → 露出真实工作区；失败 → 露出 ShellBootState
  // 错误 + 重试 UI，两者都该移除预 React 启动占位。bootReady 幂等，重复调用无副作用；
  // watchdog API 缺失时它还有直接移除占位的双保险。
  const settingsSettled = settings !== null || settingsLoadError !== null;
  useEffect(() => {
    if (!settingsSettled) return;
    bootStage("settings"); // 阶段信号：设置读取落定（只记时间，不写诊断）
    bootReady();
  }, [settingsSettled]);

  // 行动中心开关：关闭时停止定时刷新并清空聚合（Agent 事件仍照常入库）；
  // 重新开启后立即补一次聚合，无需重启应用。启动加载与事件刷新都按消费者
  // 门控：入口隐藏、行动页未打开、主界面停靠时不为不可见的徽标付聚合查询
  // （重新出现消费者时由 FullView / ActionCenterPanel 的恢复路径补刷新）。
  const actionsEnabled = settings?.actions_enabled ?? true;
  const actionsPaused = settings?.actions_paused ?? false;
  const settingsLoaded = settings !== null;
  useEffect(() => {
    if (!settingsLoaded) return;
    if (!actionsEnabled) {
      // 长期停用：清空聚合（与既有语义一致）。
      cancelActionsRefresh();
      useActionsStore.setState({ feed: null, error: null });
    } else if (actionsPaused) {
      // 临时暂停：只取消在途的自动刷新，**保留已加载的历史/通知**。
      cancelActionsRefresh();
    } else if (shouldRefreshActions()) {
      void loadActions();
    }
  }, [actionsEnabled, actionsPaused, settingsLoaded, loadActions]);

  useEffect(() => {
    const scope = createSubscriptionScope();
    // 跨窗口设置广播的修订号（单调）：倒序/重复的旧事件不覆盖新设置。
    let lastSettingsRevision = 0;
    // 通知风暴下合并刷新：一批最多触发一次任务/导航刷新（400ms 窗口），
    // 避免每个通知批次都全量拉取任务与导航。
    let taskRefreshTimer: number | null = null;
    const scheduleTaskRefresh = () => {
      if (taskRefreshTimer !== null) return;
      taskRefreshTimer = window.setTimeout(() => {
        taskRefreshTimer = null;
        refreshTasks();
        loadNavLinks();
      }, 400);
    };
    scope.add(onAgentChanged((rawPayload) => {
      // 运行时校验：非法载荷忽略，stale 旧载荷规范为全局 disconnected 刷新。
      const payload = normalizeAgentChangedPayload(rawPayload);
      if (!payload || payload.changed === false) return;
      const states = payload.states ?? {};
      const critical = ["waiting", "failed", "completed", "disconnected"].some(
        (k) => (states[k] ?? 0) > 0,
      );
      // 统一调度：节流 + 单飞 + 合并，100 条事件不再触发 100 次全量快照
      scheduleAgentRefresh(critical ? "critical" : "normal");
      // 行动中心：同一批事件只触发一次去抖聚合（与 Agent 快照互不阻塞）
      if (shouldRefreshActions()) scheduleActionsRefresh();
    }));
    scope.add(onReminderFired(() => {
      scheduleTaskRefresh();
      if (shouldRefreshActions()) scheduleActionsRefresh();
    }));
    // 延后成功（任务卡 / 倒计时 / 桌面通知任意入口）：统一弹带「撤销」的 Toast。
    // 撤销只作用于本次实际改动的行；行已被再次延后/编辑/触发时后端按
    // (id, snoozed_to) 条件恢复，旧撤销不会覆盖新状态（失败如实提示）。
    scope.add(onReminderSnoozed((p) => {
      scheduleTaskRefresh();
      const next = new Date(p.nextRemindAt);
      const nextLabel = Number.isNaN(next.getTime())
        ? p.nextRemindAt
        : `${next.getMonth() + 1}-${String(next.getDate()).padStart(2, "0")} ${String(next.getHours()).padStart(2, "0")}:${String(next.getMinutes()).padStart(2, "0")}`;
      useUiStore.getState().showToast(
        `已延后「${p.taskTitle}」至 ${nextLabel}`,
        {
          kind: "success",
          action: {
            label: "撤销",
            run: () => {
              undoSnooze(p.taskId, p.changed, p.insertedId)
                .then(([restored, dropped]) => {
                  if (restored === 0 && dropped === 0) {
                    useUiStore.getState().showToast(
                      "撤销已失效：提醒在延后后又被修改或触发",
                      { kind: "warning" },
                    );
                  } else {
                    useUiStore.getState().showToast("已撤销本次延后", { kind: "info" });
                  }
                  scheduleTaskRefresh();
                })
                .catch((e) =>
                  reportError(e, { operation: "撤销延后" }),
                );
            },
          },
        },
      );
    }));
    // 新通知/新事件：任务列表（含 Agent 建的任务）与全局统计都要刷新
    scope.add(onNotification(() => {
      scheduleTaskRefresh();
      if (shouldRefreshActions()) scheduleActionsRefresh();
    }));
    // 其他 WebView 已实际改写行动数据：本窗口的 Store 不会自动同步，
    // 必须重新读取自己的列表/计数；事件只作失效信号，不重放写操作。
    scope.add(onActionsDataInvalidated(() => {
      useActionsStore.getState().markExternalChange("list");
    }));
    scope.add(onFocusQuickAdd(() => { void openWorkbenchTarget({ tab: "tasks", sub: "new-task" }); }));
    // 快速捕获产生新条目：只有 task / todo 真正建了任务，才刷新任务列表；
    // 普通文字/链接/想法没有任务，不能用它们触发无意义的任务全量刷新。
    // payload 以后端实现为准（kind/id/task_id/status，不含正文）。
    scope.add(onQuickCaptureCreated((payload) => {
      if (payload.task_id) {
        scheduleTaskRefresh();
        // 任务已真实落库，但可能不在任务页当前视图的第一屏：给一条可定位的确认，
        // 避免用户把「没看到」误判成「没有保存」。不自动切页，尊重当前操作上下文。
        const taskId = payload.task_id;
        void fetchTask(taskId)
          .then((task) => {
            const title = task.title.length > 24 ? `${task.title.slice(0, 24)}…` : task.title;
            useUiStore.getState().showToast(t("inbox.toast.taskCreated", { title }), {
              kind: "success",
              action: {
                label: t("inbox.toast.viewTask"),
                run: () => viewTaskFromQuickCapture(task.id, task.title),
              },
            });
          })
          .catch(() => {
            // 提示失败不影响已完成的保存与列表刷新；不弹二次错误。
          });
      }
      // 收集箱仍按本 WebView 可见性刷新：完整页才拉列表，Lite 打开只刷切片，否则只刷计数。
      // 同一条事件与同一个 Store，不新增第二套事件/轮询机制。
      const ui = useUiStore.getState();
      void useCaptureStore
        .getState()
        .refreshAfterCreated(ui.tab === "inbox" && ui.collectionSub === "inbox");
    }));
    // 桌面通知「查看详情/定位本轮/通知中心」跳转：后端已激活主窗口，
    // 这里切换标签页；携带可靠 Agent ID 时把定位目标交给 AgentPanel 展开并高亮。
    // 读取 getState() 避免把 setTab 拉进依赖列表（store 引用恒定）。
    scope.add(onNotificationNavigate((p) => {
      const tab: Tab = p.tab === "history" || p.tab === "agents" || p.tab === "tasks" ? p.tab : "agents";
      void openWorkbenchTarget({ tab, sourceId: p.sourceId, sessionId: p.sessionId, refId: p.refId });
    }));
    scope.add(onModeChanged((m) => {
      // 尺寸/持久化由后端完成；这里只同步 UI（不触发数据刷新，
      // 三视图常驻挂载，切换不丢内容状态）
      syncExternal({ mode: m });
    }));
    scope.add(onThemeChanged((t) => {
      // 托盘路径：后端已写库，这里同步 store 并应用 DOM 主题
      syncExternal({ theme: t });
    }));
    scope.add(onSnapFormChanged(() => {
      // 右键菜单已持久化；这里同步偏好，吸附引擎订阅 store 后原地切换形态。
      // 停靠形态已收敛为唯一值 capsule（`docked-full` / `snap_display_mode="full"`
      // 退役：主窗停靠期只渲染 CapsuleDock，完整界面在 workspace 窗口）。
      // 因此无论事件带什么值都按 capsule 归一，绝不把不可渲染的形态写进偏好。
      syncExternal({ snap_display_mode: "capsule" });
    }));
    // 其他窗口（工作台）写入设置：重新读取权威值，避免两个 WebView 的导航/开关
    // 长期不一致。事件只带键名，不含值；读取失败保留当前值（不制造半套默认）。
    // 工作台路由/右栏宽度只属于工作台自己的布局，主窗口不消费，跳过以免每次切页
    // 都多付一次设置读取。透视（workbench_see_through_*）同理：只影响工作台窗口，
    // 主窗每次开关都全量重读设置没有意义。
    scope.add(onSettingsChanged(({ keys, revision }) => {
      // 修订号单调递增：倒序/重复的旧事件不覆盖新设置（缺省 revision 的旧后端兼容放行）。
      if (typeof revision === "number") {
        if (revision <= lastSettingsRevision) return;
        lastSettingsRevision = revision;
      }
      if (
        keys.every(
          (key) =>
            key === "workbench_layout" ||
            key === "workbench_see_through_enabled" ||
            key === "workbench_see_through_level",
        )
      ) {
        return;
      }
      void useSettingsStore.getState().load();
    }));
    scope.add(onAppReady(() => {
      // refreshTasks 已包含 loadStats（useTasksStore.refresh），不再重复发一次统计 IPC
      refreshTasks();
      loadAgents();
      loadNavLinks();
    }));
    scope.add(onWorkbenchStartupFailed(({ message }) => {
      // 启动/重复启动打开大型工作台失败：后端已把主面板显示出来兜底，
      // 这里必须给出明确原因与恢复入口，不能让用户以为「启动成功但仍是旧界面」。
      useUiStore.getState().showToast(message, {
        kind: "error",
        detail: "可从托盘菜单或快捷入口的「打开完整工作台」重试。",
      });
    }));
    // 卸载/热更新时释放全部监听（Promise 未兑现的会在兑现后立即反订阅）
    return () => {
      if (taskRefreshTimer !== null) window.clearTimeout(taskRefreshTimer);
      scope.dispose();
    };
  }, [loadAgents, refreshTasks, syncExternal, loadNavLinks, t]);

  // 卸载（或热更新）时清掉未执行的行动中心刷新调度，避免遗留定时器
  useEffect(() => () => cancelActionsRefresh(), []);

  // 跨模块动作：由各模块适配器注册到 ActionRegistry，页面只按内容筛选动作。
  // 注册幂等，组件卸载时只移除本模块动作，不影响其他窗口（各窗口动作表独立）。
  useEffect(() => {
    installTaskActions();
    return () => uninstallTaskActions();
  }, []);

  // 自定义快捷键：应用内（app_local）按键在前端按配置分发，系统级（system_global）
  // 由 Rust 侧常驻注册；录制期间不触发任何动作，旧全局监听已移除避免重复触发。
  useHotkeysRuntime();

  // 右键菜单动作桥（主窗常驻）：极简标签三项 + 托盘/悬浮栏「打开完整工作台」
  // 共用同一条 edge-tab-action 转发通道；挂载在 App 保证任意形态/隐藏状态下
  // 都有唯一监听者（原先挂在 CapsuleDock，托盘动作在非胶囊形态会无人应答）。
  useEdgeTabMenuActions();

  // Escape 关闭优先级：弹层栈里有任何一层时由栈顶消费；
  // 只有栈空（没有任何菜单 / 抽屉 / 对话框）时，Escape 才隐藏窗口。
  useEffect(() => {
    setWindowEscapeHandler(() => {
      void getCurrentWindow().hide();
    });
    return () => setWindowEscapeHandler(null);
  }, []);

  return (
    <div
      className={`dock-window mode-${mode} material-${material}${capsuleMode ? " is-capsule" : ""}`}
    >
      {settingsReady && capsuleMode && <CapsuleDock />}
      <SnapOverlay />
      <Toast />
      <TooltipLayer />
      {/* 桌面微件的唯一数据所有者：主窗口常驻，负责按布局创建/销毁独立窗口、
          推送带 revision 的快照并落盘几何。胶囊/停靠期（dock-app inert）仍需运行。 */}
      <WidgetDesktopBridge />
    </div>
  );
}

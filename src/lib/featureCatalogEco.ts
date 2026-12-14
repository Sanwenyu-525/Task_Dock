// 功能目录 · 长期生态（数据分区）
//
// 从 featureCatalog.ts 按分区拆出：本文件只存该分区的条目，顺序即规划页的
// 展示顺序。主文件按固定顺序把七个分区的数组拼成 FEATURE_CATALOG，
// 因此「调整分区顺序」等于调整页面顺序，不能随意改动 import 顺序。
import type { FeatureEntry } from "./featureCatalogMeta";

export const FEATURES_ECO: FeatureEntry[] = [
  {
    id: "eco.i18n",
    category: "ecosystem",
    title: "多语言 i18n",
    description: "界面文案抽取与英文支持。",
    detail:
      "已部分交付（v0.10）：语言资源层（zh-CN / en-US，MessageKey 类型约束）、useLocale 与「设置 → 语言」切换" +
      "（简体中文 / English / 跟随系统）；偏好写入 localStorage（taskdock.locale），即时生效、重启保留、非法值回落中文；" +
      "七项功能面板与胶囊 / 紧凑 / 极简 / 剪贴板 / 通知等已接入。2026-11-04 补：主导航 11 个入口（稳定 labelKey，" +
      "aria / data-tip / 计数同步）、设置页全部分区标题与设置项、任务 / Agent / 应用 / 工作流 / 历史页面骨架已完成中英覆盖；" +
      "切换语言不重建根组件、不丢输入与 Tab；语言偏好经 preferences.json 随备份迁移。真机走查（2026-11-04）显示" +
      "English 下导航与设置即时切换、切回中文正常。剩余 Agent 接入向导、任务 / 工作流 / 规划编辑器、剪贴板详情等" +
      "内部文案仍为中文，故整体保持 partial。",
    status: "partial",
    priority: "P2",
    existingFeatures: [
      "语言资源层与 MessageKey 类型约束（zh-CN / en-US）",
      "设置项语言切换（简体中文 / English / 跟随系统），localStorage 持久化、即时生效、重启保留、非法值回落",
      "日期 / 错误码本地化（i18n/format、i18n/errors）",
      "七项功能面板与胶囊 / 紧凑 / 极简 / 剪贴板 / 通知等已接入",
      "主导航 11 个入口（labelKey / aria / Tooltip）与设置页分区、设置项、选项、确认、Toast 已中英覆盖",
      "任务 / Agent / 应用 / 工作流 / 历史页面骨架已覆盖；切换语言即时生效且不重建根组件",
      "语言偏好镜像到 preferences.json，随完整/快速备份迁移，恢复后立即应用并回执",
    ],
    missingFeatures: [
      "Agent 接入管理向导 / 详情、任务编辑、工作流与规划编辑器、剪贴板详情等页面内部文案仍为中文硬编码",
      "部分深层空态、错误提示与动态拼接文案尚未逐条抽取",
    ],
    dependencies: ["全量文案盘点（一次性成本较高）"],
    acceptanceCriteria: ["切换语言即时生效", "不破坏现有语义 Token 与布局"],
    verification: "unverified",
    entryPoints: ["设置 → 外观与主题 → 语言"],
  },
  {
    id: "eco.widgets",
    category: "ecosystem",
    title: "桌面微件库",
    description: "迷你图表、今日进度环等可选桌面微件。",
    detail:
      "部分交付（v0.10）：主导航「微件」页提供 6 类微件（今日任务 / 下一条提醒 / Agent 状态 / 快捷操作 / " +
      "专注倒计时 / 今日效率），微件库按需开关并可选尺寸，数据只读复用各模块选择器、不新增 IPC，隐藏时不轮询；" +
      "启用状态与顺序存于 localStorage，并镜像到 preferences.json 随完整/快速备份迁移；恢复时按白名单过滤未知类型、" +
      "去重并保留支持项顺序。效率微件在任务数据变化时按需重查（120ms 合并、单在途、代际防旧响应），失败保留旧值并显示" +
      "「可能已过期 / 重试」，不做后台轮询。2026-11-04 补：6 类微件可独立放入桌面轻量窗口（专用 widget.html 宿主，不挂载完整 " +
      "App.tsx；独立 capability、普通层级/可选置顶、关闭即销毁），窗口尺寸/位置（归一化锚点 + 显示器名 + 逻辑尺寸）与" +
      "置顶偏好扩展现有布局 schema 并随备份迁移；看板启用与桌面显示相互独立。真机走查（2026-11-04）仍仅覆盖主窗内看板与" +
      "备份恢复；独立窗口拖动/多显示器/DPI 尚未真机验证（见验收报告）。",
    status: "partial",
    priority: "P2",
    existingFeatures: [
      "主导航「微件」页：6 类微件（今日任务 / 下一条提醒 / Agent 状态 / 快捷操作 / 专注倒计时 / 今日效率）",
      "微件库按需开关与尺寸（紧凑 / 标准 / 宽松），已启用计数与空态",
      "数据只读复用各模块现有选择器，不新增 IPC；未挂载时不轮询",
      "效率微件数据变更失效 + 合并刷新 + 失败过期提示与重试",
      "启用状态、顺序与尺寸持久化在 localStorage，并镜像到 preferences.json 随备份迁移",
      "独立桌面窗口宿主（widget.html + 专用 capability），支持桌面显示/移除、置顶、重置位置与拖动保存",
      "桌面窗口配置（尺寸/锚点/显示器/置顶）与看板启用独立，并随备份恢复",
    ],
    missingFeatures: [
      "独立窗口真机验证：多显示器插拔、100–200% DPI、重启恢复与资源回收（自动化未覆盖）",
      "复杂磁吸 / 自动隐藏编辑器（明确不在首版范围）",
      "微件注册机制未对外开放",
    ],
    dependencies: ["窗口管理能力（独立小窗、DPI、多显示器）已具备"],
    acceptanceCriteria: ["微件可独立开关", "隐藏后不留后台轮询"],
    verification: "unverified",
    entryPoints: ["主导航 → 微件"],
  },
  {
    id: "eco.plugins",
    category: "ecosystem",
    title: "第三方插件系统及沙箱",
    description: "第三方 Adapter / 视图插件，含沙箱与权限设计。",
    detail: "允许第三方扩展 Adapter 与视图（WASM 或动态库形态），必须先完成沙箱与权限设计：插件不可直接访问用户数据库与剪贴板正文，事件经统一管线进入。",
    status: "planned",
    priority: "P2",
    existingFeatures: ["Adapter 生命周期命令（安装 / 验证 / 卸载）可作为机制参照"],
    missingFeatures: ["插件清单与权限模型", "沙箱执行环境", "插件市场或手动安装流程"],
    dependencies: ["安全设计评审先行"],
    acceptanceCriteria: ["插件越权访问被拒绝", "卸载插件后无残留监听"],
    verification: "unverified",
  },
  {
    id: "eco.sync",
    category: "ecosystem",
    title: "WebDAV / 文件同步",
    description: "用户显式开启的自托管数据同步，默认永不开启。",
    detail: "基于现有本地备份引擎（流式 JSONL bundle + 完整性校验）提供可选同步：WebDAV 或文件目录，用户显式选择目标，默认永不开启。不含云服务。",
    status: "planned",
    priority: "P2",
    existingFeatures: ["本地每日自动备份 + 备份下载 / 恢复"],
    missingFeatures: ["WebDAV 客户端", "同步冲突策略", "同步状态与手动触发界面"],
    dependencies: ["备份 manifest 版本兼容", "凭据存储安全（不落可提交文件、不入日志）"],
    acceptanceCriteria: ["默认关闭", "冲突时不静默覆盖任一端", "凭据不入日志与备份"],
    verification: "unverified",
  },
  {
    id: "eco.cross-platform",
    category: "ecosystem",
    title: "macOS / Linux 适配",
    description: "补齐非 Windows 平台的窗口材质、托盘与剪贴板实现。",
    detail: "架构已预留跨平台抽象（窗口 / 托盘逻辑），需补齐 macOS Vibrancy、Linux AppIndicator、剪贴板平台层与真机验收。当前仅支持 Windows。",
    status: "planned",
    priority: "P2",
    existingFeatures: ["窗口 / 托盘 / 剪贴板的平台抽象边界已预留"],
    missingFeatures: ["macOS Vibrancy / 材质", "Linux AppIndicator 托盘", "剪贴板 platform 层实现", "真机验收"],
    dependencies: ["跨平台开发与验收环境"],
    acceptanceCriteria: ["核心流程在目标平台可用", "平台差异如实标注不降级为假实现"],
    verification: "unverified",
  },

];

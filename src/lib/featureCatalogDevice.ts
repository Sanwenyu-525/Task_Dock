// 功能目录 · 设备、系统与数据（数据分区）——条目与顺序由 featureCatalog.ts 拼装。
import type { FeatureEntry } from "./featureCatalogMeta";

export const FEATURES_DEVICE: FeatureEntry[] = [
  {
    id: "mobile.companion",
    category: "system",
    title: "移动端伴随应用",
    description: "Android 伴随端：配对、任务/收集箱/笔记增量同步、文件互传、统一采集与主屏入口。",
    detail:
      "桌面端与手机端不是 UI 复制关系：手机端以本地 SQLite 为主，通过用户显式发起的局域网配对与桌面端同步，" +
      "并保留手机独有能力（系统分享接收、拍照/相册采集、语音速记、主屏小组件、快捷方式）。" +
      "已实现：扫码/深链配对（TLS-only + 叶证书 SPKI 指纹固定、缺指纹 fail-closed、设备列表与撤销）、" +
      "任务/收集箱/笔记双向增量同步（载荷加密、rev + outbox、字段级自动合并、冲突页、墓碑）、" +
      "文件互传 v1（双向分块加密、SAF 接收目录）、统一采集中心、系统分享（文本/图片/文件/多选）、" +
      "主屏小组件与工作台入口自定义、移动端本地任务/提醒/笔记/设置。" +
      "物理机证据（vivo V2323A，2026-11-09 / 11-13 / 11-14）覆盖配对、双向同步、文件互传、分享接收与采集；" +
      "但整体仍登记为 partial：后台自动同步只有设计（前台自动同步已落地），" +
      "没有 workspace_projects 项目空间同步与跨设备工作接续，没有 iOS 端，收集箱/笔记墓碑日志保留期清理未实现。",
    status: "partial",
    priority: "P1",
    existingFeatures: [
      "配对与连接：应用内扫码/深链、SPKI 指纹固定、TLS-only、连接测试、桌面设备列表与撤销、强停重启后配对保持",
      "任务同步：手动 pull/push、载荷加密、rev/outbox、冲突页与字段级自动合并、墓碑",
      "收集箱与笔记同步：笔记整篇双向、收集箱仅 inbox（handled 为墓碑）",
      "文件互传 v1：双向分块加密、SAF 接收目录、打开预览与删除清理",
      "统一采集中心：拍照/相册/文件/文本/语音速记，单事务保存到收集箱/任务/笔记，clientId 幂等，附件与实体稳定关联",
      "系统分享接收：text/图片/文件/多选，流式复制、上限与逐项失败隔离、签名去重",
      "主屏小组件 2×2 / 4×2、系统快捷方式、工作台入口自定义（两端隔离）",
      "移动端本地任务/重复任务/提醒/笔记/设置；SQLite 迁移与 outbox 同事务",
    ],
    missingFeatures: [
      "后台/自动同步仅完成设计（前台自动同步已落地），无 WorkManager 定期同步与系统级保活",
      "没有 workspace_projects / 专业工作台项目同步，跨设备工作接续未实现",
      "iOS 端未规划、未实现",
      "收集箱/笔记墓碑日志保留期清理未实现",
      "TLS v2 真机复验在无连接设备时未执行；部分厂商后台限制与图片分享取消空态未覆盖",
    ],
    dependencies: [
      "TLS + SPKI 传输层（协议 v2，fail-closed）",
      "桌面端 mobile_sync / 文件互传服务与设备身份表",
      "apps/mobile SQLite（v5）与 outbox 机制",
    ],
    acceptanceCriteria: [
      "配对后强停重启仍保持，撤销后立即拒绝访问",
      "双向同步在冲突时可解释，不静默覆盖任一端",
      "文件互传内容哈希一致，断线可续",
      "采集/分享落库幂等，重复提交不产生重复条目",
      "后台同步接入后不重复拉取、不无限轮询",
    ],
    verification: "unverified",
    entryPoints: [
      "完整工作台左侧导航「手机」",
      "Android 应用（配对后使用）",
    ],
  },
  {
    id: "mobile.virtual-display",
    category: "system",
    title: "Android 屏幕镜像与独立虚拟屏",
    description: "桌面端通过 ADB/scrcpy 启停镜像与独立虚拟屏会话，让不同 Agent 使用各自的手机工作界面。",
    detail:
      "2026-11-13 完成技术预研，2026-11-14 已交付实现：UI 在手机页「屏幕控制」，" +
      "命令层提供 vd_probe / vd_devices / vd_list_apps / vd_start / vd_stop / vd_sessions / vd_focus / " +
      "vd_screenshot / vd_screenshot_export / vd_diagnostics / vd_reconnect；" +
      "两种模式：mirror（与手机实体屏同画面）与 virtual（--new-display + --start-app，手机可继续使用自己的应用）。" +
      "会话有完整状态机（starting/running/stopping/stopped/error/disconnected）与阶段（process→display→app→video→ready），" +
      "不允许仅凭 PID 判成功；25s 无视频流转 error 并回收；停止先 WM_CLOSE，5s 有界等待后强杀，Job Object 兜底。" +
      "2026-11-18 新增投屏窗口伴随系统：每个 Session 一个独立控制栏（返回 / Home / 最近任务 / 截图 / 展开），" +
      "普通窗口外置、最大化 / 全屏内置，全屏默认隐藏并支持底部触发；控制栏不抢 scrcpy 键盘焦点，scrcpy 窗口统一品牌化。" +
      "多屏实验默认关闭，开启后最多 2 个会话，同一设备+模式+应用只允许一个活动会话；" +
      "截图按用户点击触发，残留虚拟屏可诊断并重连清理。" +
      "边界：控制栏原生窗口、多显示器 / DPI、品牌图标与完整真机链路仍为 ENVIRONMENT BLOCKED（2026-11-18 验收报告结论为部分通过）。" +
      "明确不做：自研编码/WebRTC、MediaProjection 冒充、root/刷机、自动装 APK、嵌入 Tauri 窗口、云端远控。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "屏幕镜像（mirror）与独立虚拟屏（virtual）共用同一 SessionManager，不另建投屏服务",
      "设备探测、去重与工具链定位（TASK_DOCK_ADB / TASK_DOCK_SCRCPY → PATH → 常见路径）",
      "会话状态机与阶段推进：启动超时、早退、断连、主动关闭分别给出可读状态",
      "应用选择与启动入口校验（cmd package query-activities）",
      "窗口定位（按会话 PID 找 scrcpy 顶层窗口并前置）、PrintWindow 截图、截图存暂存架/另存",
      "残留虚拟屏诊断（dumpsys display）与重连 ADB 清理",
      "投屏窗口控制栏（2026-11-18）：每 Session 独立工具栏，返回 / Home / 最近任务 / 截图 / 展开；普通窗口外置、最大化 / 全屏内置，全屏底部触发与延迟隐藏，不抢 scrcpy 焦点",
      "scrcpy 窗口品牌化：统一标题、图标与稳定 AUMID（不把短生命周期 session_id 当 AUMID）",
      "多屏实验（默认关闭，开启后最多 2 个会话，每个会话独立关闭）",
      "运行期身份只存内存（serial/package/session 不写 SQLite、不新增设置键）；与自有 TLS 配对身份分离",
    ],
    missingFeatures: [],
    dependencies: [
      "adb / scrcpy 外部工具链（缺失时 fail-closed 并给出安装提示）",
      "Windows 进程与 Job Object 回收能力",
      "Android 设备的开发者选项与 USB 调试授权",
    ],
    acceptanceCriteria: [
      "启动 25s 内无视频流必须转 error 并回收，不显示假成功",
      "关闭只回收本进程创建的 scrcpy，不影响用户手动启动的实例",
      "强杀 Task Dock 后 Job Object 回收全部会话",
      "虚拟屏应用未启动时明确警告而不是宣称 ready",
      "同一设备+模式+应用不会出现两个活动会话",
    ],
    verification: "unverified",
    entryPoints: [
      "完整工作台左侧导航「手机」→「屏幕控制」",
      "会话列表中的定位 / 截图 / 诊断 / 关闭",
    ],
  },
  {
    id: "system.settings",
    category: "system",
    title: "设置中心",
    description:
      "统一设置宿主：六个一级分类、17 个分组、搜索定位、模块启停与数据管理。",
    detail:
      "设置中心是全部偏好与运维入口的统一宿主（导航「设置」，Ctrl+0）：" +
      "六个一级分类（通用与外观、功能与应用、通知与语音、数据与资源、接入与诊断、帮助与教程）共 17 个稳定分组；" +
      "设置项经 ALLOWED_KEYS 白名单与版本化迁移写 SQLite，非法值拒绝而不是静默写入；" +
      "支持分组内搜索与分类跳转、模块启停、应用管理、剪贴板、通知、语音、备份、资源、诊断、Agent / MCP、开发者与帮助入口。" +
      "所有变更经同一 settings store 即时应用，托盘、标题栏与胶囊共享同一份状态。" +
      "边界：开发者分组面向排障，不承诺稳定 UI；跨版本兼容由迁移与白名单保证，不提供任意键写入。",
    status: "implemented",
    priority: "P2",
    existingFeatures: [
      "六个一级分类、17 个稳定分组，分类与分组均为稳定 ID",
      "设置页内搜索：分组标题、分类标题与别名命中，可跳转分组",
      "模块启停（ModuleRunControl + useLifecycleStore），多入口状态同步",
      "应用管理、剪贴板、通知、提示音、TTS、语音缓存、资源清理、备份恢复、诊断、Agent / MCP 入口",
      "设置写入白名单与版本化迁移；非法值拒绝，不产生半写入",
      "开发者分组：模拟数据、调试开关与运行时信息（面向排障）",
    ],
    missingFeatures: [],
    dependencies: [
      "settingsCategories / settingsSections 注册表",
      "db::Settings 与 ALLOWED_KEYS",
      "各功能设置组件与 bridge 命令",
    ],
    acceptanceCriteria: [
      "六个分类与 17 个分组全部可见且可搜索",
      "非法设置值被拒绝且原值保持不变",
      "模块启停后胶囊、工作台与资源页状态一致",
      "重启与备份恢复后设置保持",
    ],
    verification: "unverified",
    entryPoints: [
      "完整工作台左侧导航「设置」（Ctrl+0）",
      "托盘 / 标题栏「设置」",
    ],
  },
  {
    id: "system.audio",
    category: "system",
    title: "提示音、语音播报与语音包",
    description:
      "事件驱动的统一音频服务：合成提示音、Windows 本地 TTS、持久缓存与自定义语音包。",
    detail:
      "统一音频服务（docs/audio/audio-notifications.md）已落地：后端只向主窗口广播 audio-event，" +
      "前端唯一 AudioNotificationService 负责去重、完成合并、优先级、有界队列与串行播放；" +
      "提示音用 Web Audio 合成，不依赖音频资源包；语音走 WinRT SpeechSynthesizer 常驻工作线程，" +
      "持久缓存只保存白名单短语，动态文本不落盘；支持导入自定义 MP3 / WAV 语音包并按固定短语映射；" +
      "设置页可试听、调音量 / 语速 / 音色、关闭 TTS 或全局静音。音频失败不影响事件入库与通知历史。" +
      "边界：仅 Windows WinRT；云端 TTS、语音助手与任意文本缓存均不做；真实系统音频输出与多设备切换需真机听感验收。",
    status: "implemented",
    priority: "P2",
    existingFeatures: [
      "事件驱动：Agent 状态迁移、任务到期、日程提醒、失联扫描统一进入音频队列",
      "去重（eventId）+ 完成合并（600ms 首条窗口）+ 优先级 + 24 条有界队列 + 串行播放",
      "提示音：Web Audio 合成音调，音量 0 完全静音，切换设置立即中止当前播放",
      "语音播报：WinRT 本地 TTS，语音枚举、语速 / 音色选择与超时取消",
      "持久缓存：只缓存白名单短语，动态文本不落盘；缓存可清理",
      "自定义语音包：导入 MP3 / WAV、重命名、删除与固定短语映射",
      "设置页试听占用同一播放通道，不产生叠音",
    ],
    missingFeatures: [],
    dependencies: [
      "audio::AudioService 与 WinRT TTS 常驻线程",
      "audio-event 后端广播与前端唯一 AudioNotificationService",
      "语音包资源目录与 TTS 缓存目录",
    ],
    acceptanceCriteria: [
      "同一事件只播放一次，完成事件按窗口合并",
      "高优先级事件不被低优先级队列饿死",
      "关闭 TTS / 全局静音后立即停止且不再合成",
      "动态文本不进入持久缓存",
      "音频失败不影响通知历史与业务状态",
    ],
    verification: "unverified",
    entryPoints: [
      "设置 → 通知与语音 → 提示音",
      "设置 → 通知与语音 → 语音播报",
      "设置 → 通知与语音 → 语音缓存 / 自定义语音包",
    ],
  },
  {
    id: "system.tray-autostart",
    category: "system",
    title: "托盘、开机自启与单实例",
    description:
      "托盘常驻菜单、开机自启、单实例参数转交与快速入口。",
    detail:
      "托盘与启动链路已落地：托盘图标按 Agent 状态切换并显示未处理摘要 tooltip；" +
      "右键菜单与主窗菜单同源（显示 / 隐藏、快速捕获、快速记录、模式切换、主题、备份、退出等）；" +
      "开机自启写注册表，并在 --autostart 启动时不弹主窗、不抢焦点；" +
      "单实例插件把第二实例 argv 转交给首实例，SendTo 优先于 Autostart；" +
      "托盘退出走统一退出确认与挂起写库保护。" +
      "边界：托盘菜单项与主窗菜单必须同源；真实托盘点击、系统通知与多实例转交需原生真机验收。",
    status: "implemented",
    priority: "P2",
    existingFeatures: [
      "托盘图标按 Agent 状态切换，tooltip 显示未处理摘要并做节流缓存",
      "托盘右键菜单与主窗菜单同源：显示 / 隐藏、快速捕获、快速记录、模式、主题、备份、退出",
      "开机自启：注册表写入与 --autostart 静默启动（不弹主窗、不抢焦点）",
      "单实例：第二实例 argv 转交首实例，SendTo 优先于 Autostart",
      "托盘退出统一走退出确认与挂起写库保护",
      "托盘 / 右键菜单提供快速捕获与快速记录第二入口",
    ],
    missingFeatures: [],
    dependencies: [
      "Tauri tray builder 与统一菜单定义",
      "autostart 注册表命令",
      "single-instance 插件与启动意图解析",
    ],
    acceptanceCriteria: [
      "托盘图标状态与 Agent 状态一致，tooltip 不频繁刷新",
      "开机自启后不弹主窗、不抢焦点，手动启动正常显示",
      "第二实例启动时由首实例接管，不产生双托盘",
      "托盘退出不丢未落库数据",
    ],
    verification: "unverified",
    entryPoints: [
      "系统托盘图标右键菜单",
      "托盘 / 右键菜单「快速捕获」「快速记录」",
      "设置 → 窗口与快捷键 → 开机自启",
    ],
  },
  {
    id: "system.resources",
    category: "system",
    title: "资源管理与智能清理",
    description: "诚实的资源占用视图与可证明安全的清理：应用缓存、孤儿文件、用户级系统垃圾与进程诊断。",
    detail:
      "资源管理与系统资源监控分开：这里管理 Task Dock 自身的文件资源、可证明归属的缓存/孤儿文件，以及用户显式选择的系统垃圾，" +
      "不做常驻监控、不替代任务管理器。实现要点：预览只读、执行只接受服务端 previewId（5 分钟、一次性消费、最多 32 个）；" +
      "后端对每个候选重新校验根目录归属、文件身份、大小、修改时间与年龄，占用中或已变化的文件跳过；" +
      "应用缓存清理与用户级磁盘清理是两套独立能力，类别、扫描根、预览记录与作业闸都不共享；" +
      "与暂存架 producer/maintenance 互斥，Agent spool、备份恢复与其他无法证明可安全删除的文件不纳入扫描。" +
      "另有应用自身 CPU/内存/运行时长、系统内存、磁盘概览、只读进程诊断与可测量的应用内存缓存释放；所有采样由进入页面或手动刷新触发。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "应用缓存清理：TTS 缓存、超过 24h 的暂存架原子写入残留、确认无引用的剪贴板/暂存架缩略图（扫描/预览/清理）",
      "用户级磁盘清理：回收站、用户/系统临时文件、崩溃转储；默认不勾选，扫描只读，执行需二次确认",
      "安全删除：单次消费预览、根目录归属复核、文件身份/大小/时间/年龄复核、占用中跳过、父目录重命名防护、并发作业闸",
      "与暂存架维护互斥（producer/maintenance），不清理无法证明归属的目录",
      "资源占用分析：自身 CPU/内存/运行时长、系统内存、所在磁盘概览、应用数据占用分布",
      "只读进程诊断与可测量的应用内存缓存释放；非 Windows 平台如实提示不支持",
      "清理结果按类别报告保留项、失败原因与实际释放量；回收站清空按前后文件系统口径测量，失败显示「无法复核」",
    ],
    missingFeatures: [],
    dependencies: [
      "resource_cleanup 服务层（previewId / 作业闸 / 归属分级）",
      "fs_safety 与 audio/cache、shelf 维护互斥",
      "Windows Shell（回收站清空）与进程采样",
    ],
    acceptanceCriteria: [
      "未预览或预览过期时不能执行清理",
      "执行时文件已变化/被占用则跳过并如实报告，不按预览结果盲删",
      "应用缓存与用户级垃圾的删除范围互不扩大",
      "不清理 Agent spool、备份恢复等无法证明归属的文件",
      "清理失败不静默，保留可复核原因",
    ],
    verification: "unverified",
    entryPoints: [
      "完整工作台左侧导航「资源」",
      "设置 → 数据与资源 → 资源管理",
    ],
  },
  {
    id: "system.diagnostics",
    category: "system",
    title: "诊断中心",
    description: "脱敏诊断日志的异常聚合、操作链追踪、报告导出与清理，用于故障定位而非业务审计。",
    detail:
      "诊断日志绝不进入 SQLite，也不替代任何业务记录：清理诊断日志不影响任务、Agent 事件、剪贴板、工作流回执、备份与文件投递恢复记录。" +
      "链路：前端有界队列批量 IPC + Rust tracing Layer → 统一 DiagnosticEvent → 有界队列（1024）→ 单写线程 → JSONL 轮转/保留 + 指纹窗口聚合；" +
      "诊断中心是薄视图，查询/摘要/导出/清理全部复用 diagnostics* 命令，页面只在可见时请求一次，不做后台轮询。" +
      "两种查询模式：异常列表（最低 WARN）与按 operationId 的操作链（DEBUG/INFO 全量事件按时间升序）；读取失败显示失败原因并可重试，不把失败当空态。" +
      "清理需二次确认，CONFLICT/TIMEOUT 原样展示、不自动重试。入口默认隐藏在导航自定义中，可由用户显式开启。",
    status: "implemented",
    priority: "P2",
    existingFeatures: [
      "统一 DiagnosticEvent 字段与脱敏规则（不记录正文、路径、密钥）",
      "有界队列 + 单写线程 + JSONL 轮转/保留，异常按指纹窗口聚合",
      "诊断中心页面：异常列表、按 operationId 的操作链、级别/时间筛选、分页",
      "摘要统计、脱敏报告导出、打开日志目录、二次确认清理",
      "失败可解释（读取失败/冲突/超时分别展示），页面隐藏时丢弃在途响应",
      "设置页「诊断与日志」分级与详细日志开关",
    ],
    missingFeatures: [],
    dependencies: [
      "diagnostics 写入层与本地 JSONL 目录",
      "bridge.ts diagnostics* 命令与事件队列",
    ],
    acceptanceCriteria: [
      "关闭详细日志后不再写 DEBUG/INFO，但 WARN/ERROR 仍可定位",
      "操作链查询只按 operationId，不混入列表筛选条件",
      "导出报告不含正文、路径或密钥",
      "清理不影响任何业务表与备份",
      "读取失败不显示为空列表",
    ],
    verification: "unverified",
    entryPoints: [
      "完整工作台左侧导航「诊断中心」（默认隐藏，可在导航自定义开启）",
      "设置 → 诊断与日志",
    ],
  },
  {
    id: "system.backup",
    category: "system",
    title: "备份与恢复",
    description: "完整/快速备份、原子导出与可续跑恢复，覆盖业务表、设置、剪贴板图片与暂存文件。",
    detail:
      "备份基于流式 JSONL bundle + 完整性校验：完整备份覆盖 BACKUP_TABLES 登记的业务表（含 Clipboard / Shelf / Notes / Focus / Workflows / Planning）、设置、" +
      "剪贴板图片与暂存文件；快速备份按约定裁剪。用户偏好（语言、微件布局、应用网格排序）写入 preferences.json 随备份迁移，" +
      "旧备份缺字段时保留本机值而不是清空。恢复有状态机：异常退出可续跑或回滚，恢复点/manifest 版本参与兼容判断。" +
      "性能验收 P1-04 为 PASS（有边界）：100k 夹具 61.9MB 往返、真机 78.44MB 全量恢复 14.28s、25 表一致、21 个恢复故障测试；" +
      "多 GB 包、恢复非常量内存未测。",
    status: "implemented",
    priority: "P1",
    existingFeatures: [
      "完整 / 快速备份与导出；业务表、设置、剪贴板图片与暂存文件纳入同一 bundle",
      "恢复状态机：失败可续跑或回滚，异常退出的中间态可识别",
      "备份 manifest / 版本兼容校验与 BACKUP_TABLES 表清单",
      "用户偏好随 preferences.json 迁移，旧备份缺字段保留本机值",
      "恢复故障测试 21 项；100k 夹具 61.9MB 往返与真机 78.44MB 全量恢复 14.28s、25 表一致",
    ],
    missingFeatures: [],
    dependencies: [
      "BACKUP_TABLES 登记与迁移版本",
      "数据目录隔离（TASK_DOCK_DATA_DIR）与磁盘空间预检",
      "恢复状态机与备份 manifest 格式",
    ],
    acceptanceCriteria: [
      "完整/快速备份均可导出并在另一实例恢复",
      "恢复中断后可续跑或回滚，不留下半恢复状态",
      "旧版本备份恢复后缺失字段保留本机值",
      "敏感信息不进入备份 header 或可提交文件",
    ],
    verification: "verified",
    entryPoints: [
      "设置 → 数据与资源 → 备份与恢复",
      "托盘 / 设置中的快速备份入口",
    ],
  },
  {
    id: "security.secure-vault",
    category: "system",
    title: "安全保险箱",
    description:
      "独立加密库保存账号密码、API Key、许可证、恢复资料与私密备忘；主密码/恢复密钥双信封，锁定后清空明文。",
    detail:
      "P1 本地 MVP 已落地：独立 secure-vault.db（不进入主库迁移与普通备份）、AES-256-GCM + Argon2id（64 MiB/3 次）" +
      "主密码 KEK 与 20 字节恢复密钥双信封封装同一 DEK；记录按字段二级 HKDF 子密钥加密，AAD 绑定记录/字段/版本。" +
      "解锁后仅内存索引，锁定清空 DEK、列表、详情与搜索；闲置/后台/系统锁屏/休眠/窗口关闭由 Rust 侧判定。" +
      "复制走剪贴板写入并 30 秒自动清除（内容被替换则不覆盖）；加密备份 .tdvault；不向 Agent/MCP/CLI/普通搜索暴露。" +
      "P2 移动端与端到端同步、P3 自动填充/Agent 授权尚未实现；P1 未做真机与性能验收，verification=unverified。",
    status: "partial",
    priority: "P1",
    existingFeatures: [
      "独立加密数据库与独立解锁会话，不复用主库 SQLite 连接",
      "Argon2id 主密码 + 独立恢复密钥双信封，改主密码只重封装 DEK",
      "账号密码 / API Key / 许可证 / 恢复资料 / 私密备忘 / 设备凭据 / SSH 私钥记录",
      "加密字段、分类、标签、设置、最近使用时间；明文仅标题/账号/网址等检索元数据",
      "解锁后内存搜索；锁定清空列表、详情、搜索与剪贴板令牌",
      "密码生成器与强度评估（CSPRNG + 拒绝采样）",
      "闲置/后台/系统锁屏/休眠/窗口关闭自动锁定",
      "剪贴板写入 + 到期清除 + 内容比对避免误删",
      "加密备份导出/检查/导入与审计事件（不记录字段值）",
    ],
    missingFeatures: [
      "P2：移动端保险箱、生物识别、端到端加密同步、设备授权/撤销",
      "P3：浏览器扩展与安全自动填充、凭据到期提醒、Agent 短时授权",
      "P1 未实现备份合并/覆盖导入（仅空库导入为新库）与真机/性能验收",
    ],
    dependencies: [
      "Tauri 2 / Rust 命令层与窗口事件",
      "Windows CNG / ring 随机数与 AES-GCM（RustCrypto）",
      "独立数据目录与备份文件选择",
    ],
    acceptanceCriteria: [
      "数据库、WAL、备份文件与日志中均无法直接检索到密码明文",
      "错误主密码/恢复密钥、篡改密文、跨记录 AAD 替换均验证失败",
      "锁定后普通命令返回 VAULT_LOCKED，UI 不再展示标题/字段",
      "闲置、后台、系统锁屏、休眠与窗口关闭均触发锁定",
      "复制内容到期清除；用户复制新内容后旧定时器不误删",
      "加密备份在另一实例可恢复且旧版本/损坏文件有明确错误",
    ],
    verification: "unverified",
    entryPoints: ["工作台 → 安全保险箱"],
  },
];

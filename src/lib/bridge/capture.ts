//! capture 域的 IPC 封装：快速捕获与语音输入。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { TtsVoicesReport, TtsSynthesisReport, TtsCacheReport, TtsCacheClearReport, VoiceEventKind, VoicePack, VoiceClip, VoiceAssetImportResult, VoiceDeleteResult, AudioEventPayload, CaptureState, CaptureItem, CaptureFocusPage, CaptureBatchReport, CaptureShelfDelivery, CaptureBatchDeliveryReport, CaptureAttachment, SubmitCaptureInput, SubmitCaptureResult, CaptureDraftSaved, QuickCaptureShowResult, QuickCaptureHideResult, CaptureVoiceStartResult, QuickCaptureCreatedEvent, CaptureVoiceText, CaptureVoiceStatus, ShelfItem } from "../contracts/models";
export const voicePacksList = () => invoke<VoicePack[]>("voice_packs_list");

export const voicePackCreate = (name: string) =>
  invoke<string>("voice_pack_create", { name });

export const voicePackRename = (packId: string, name: string) =>
  invoke<void>("voice_pack_rename", { packId, name });

export const voicePackDelete = (packId: string) =>
  invoke<VoiceDeleteResult>("voice_pack_delete", { packId });

export const voiceAssetImport = (packId: string, path: string) =>
  invoke<VoiceAssetImportResult>("voice_asset_import", { packId, path });

export const voiceAssetRemove = (packId: string, assetId: string) =>
  invoke<VoiceDeleteResult>("voice_asset_remove", { packId, assetId });

export const voiceBindingSet = (
  packId: string,
  eventKind: VoiceEventKind,
  assetId: string | null,
) => invoke<void>("voice_binding_set", { packId, eventKind, assetId });

export const voiceResolveClip = (eventKind: VoiceEventKind) =>
  invoke<VoiceClip | null>("voice_resolve_clip", { eventKind });

export const voiceAssetPath = (assetId: string) =>
  invoke<string>("voice_asset_path", { assetId });

export const ttsListVoices = () => invoke<TtsVoicesReport>("tts_list_voices");

export const ttsSynthesize = (args: {
  text: string;
  voiceId?: string;
  gender?: string;
  rate?: number;
  persist?: boolean;
  /** 合成引擎；缺省为 system。不可用引擎返回结构化 engine_unavailable */
  engine?: string;
}) => invoke<TtsSynthesisReport>("tts_synthesize", args);

export const ttsCacheStats = () => invoke<TtsCacheReport>("tts_cache_stats");

export const ttsCacheClear = () => invoke<TtsCacheClearReport>("tts_cache_clear");

export const onAudioEvent = (cb: (payload: AudioEventPayload) => void): Promise<UnlistenFn> =>
  listen<AudioEventPayload>("audio-event", (e) => cb(e.payload));

export const quickCaptureState = () => invoke<CaptureState>("quick_capture_state");

/** 保存草稿；content trim 后为空 = 清空草稿（后端仍返回 saved_at）。 */
export const quickCaptureSaveDraft = (kind: string, content: string) =>
  invoke<CaptureDraftSaved>("quick_capture_save_draft", { kind, content });

export const quickCaptureClearDraft = () => invoke<void>("quick_capture_clear_draft");

export const quickCaptureSetLastType = (kind: string) =>
  invoke<void>("quick_capture_set_last_type", { kind });

export const quickCaptureSubmit = (input: SubmitCaptureInput) =>
  invoke<SubmitCaptureResult>("quick_capture_submit", { input });

/** status：null/"all" = 全部；"inbox" = 未处理；kind/query 可选；limit 默认 50、上限 200。 */
export const quickCaptureList = (
  status?: string | null,
  kind?: string | null,
  query?: string | null,
  limit?: number,
  offset?: number,
) =>
  invoke<CaptureItem[]>("quick_capture_list", {
    status: status ?? null,
    kind: kind ?? null,
    query: query ?? null,
    limit,
    offset,
  });

/** 按 ID 读单条：全局搜索定位越页时补齐列表项，不伪造总数。 */
export const quickCaptureGet = (id: string) =>
  invoke<CaptureItem>("quick_capture_get", { id });

/** 专注处理页：keyset 分页；首次传 cursor=null，翻页原样回传 next_cursor。 */
export const quickCaptureFocusPage = (opts?: {
  status?: string | null;
  kind?: string | null;
  query?: string | null;
  limit?: number;
  cursor?: string | null;
  sessionToken?: string | null;
}) =>
  invoke<CaptureFocusPage>("quick_capture_focus_page", {
    status: opts?.status ?? null,
    kind: opts?.kind ?? null,
    query: opts?.query ?? null,
    limit: opts?.limit ?? 30,
    cursor: opts?.cursor ?? null,
    sessionToken: opts?.sessionToken ?? null,
  });

/** 批量标记已处理：最多 100 条，converted 不降级，逐项报告失败。 */
export const quickCaptureBatchMarkHandled = (ids: string[]) =>
  invoke<CaptureBatchReport>("quick_capture_batch_mark_handled", { ids });

/** 批量转任务：最多 100 条，单条失败不回滚其余成功项。 */
export const quickCaptureBatchConvertToTask = (ids: string[]) =>
  invoke<CaptureBatchReport>("quick_capture_batch_convert_to_task", { ids });

/** 投递到暂存分区：同一条目 + 分区只创建一次，重复调用返回既有条目。 */
export const quickCaptureShelfDeliver = (captureId: string, groupId: string) =>
  invoke<CaptureShelfDelivery>("quick_capture_shelf_deliver", {
    captureId,
    groupId,
  });

/**
 * 批量投递到暂存分区：统一后端命令，逐条返回状态（delivered / duplicate /
 * failed / skipped）与原因；失败项可单独重试，已投递项不会重复创建。
 */
export const quickCaptureBatchDeliver = (ids: string[], groupId: string) =>
  invoke<CaptureBatchDeliveryReport>("quick_capture_batch_deliver", { ids, groupId });

export const quickCaptureMarkHandled = (id: string) =>
  invoke<CaptureItem>("quick_capture_mark_handled", { id });

export const quickCaptureDelete = (id: string) => invoke<void>("quick_capture_delete", { id });

/** 转为任务（后端复用任务创建链路并回写 task_id/status）。 */
export const quickCaptureConvertToTask = (id: string) =>
  invoke<CaptureItem>("quick_capture_convert_to_task", { id });

export const quickCaptureShow = () =>
  invoke<QuickCaptureShowResult>("quick_capture_show");

/**
 * 只做前台激活（窗口已显示但系统未自动给焦点时的一次补救）。
 * 返回是否已确认在前台；后端有每轮显示的次数上限，不会无界抢焦点。
 */
export const quickCaptureFocus = () => invoke<boolean>("quick_capture_focus");

/**
 * 隐藏捕获窗口并恢复原前台焦点（后端实现）。
 * 返回是否真的收起（以及是否本来就不可见）；失败会抛出，前端必须给出反馈，
 * 不能静默吞掉。reason 仅用于前端语义标注，不会发给后端。
 */
export const quickCaptureHide = (_reason?: "user" | "success") =>
  invoke<QuickCaptureHideResult>("quick_capture_hide");

/**
 * 添加一张粘贴图片：`dataBase64` 是前端 canvas 归一化后的 PNG，
 * 后端再做签名/尺寸校验、落盘并返回附件元数据。失败时抛出可展示的错误。
 */
export const quickCaptureAddAttachment = (dataBase64: string, mime: string) =>
  invoke<CaptureAttachment>("quick_capture_add_attachment", { dataBase64, mime });

/** 删除草稿附件（同时删除磁盘文件）；已提交条目的图片不走这里。 */
export const quickCaptureRemoveAttachment = (id: string) =>
  invoke<void>("quick_capture_remove_attachment", { id });

/** 附件缩略图（data URL，约 192px）；不存在时返回 null。 */
export const quickCaptureAttachmentThumb = (id: string) =>
  invoke<string | null>("quick_capture_attachment_thumb", { id });

/** 附件原图（data URL）；仅用于大图预览，不参与列表渲染。 */
export const quickCaptureAttachmentPreview = (id: string) =>
  invoke<string | null>("quick_capture_attachment_preview", { id });

/**
 * 把一张图片附件另存为暂存架的托管图片副本（逐张显式操作）。
 * 原收集箱条目与附件保持不变；后端复用 `shelf::add_managed_png` 的配额与缩略图逻辑。
 */
export const quickCaptureAttachmentToShelf = (id: string) =>
  invoke<ShelfItem>("quick_capture_attachment_to_shelf", { id });

export const quickCaptureVoiceStart = () =>
  invoke<CaptureVoiceStartResult>("quick_capture_voice_start");

/**
 * 停止听写并释放麦克风；返回停止瞬间才定稿的片段
 * （WinRT StopAsync 会补发待定结果；未启动过时为空数组）。
 */
export const quickCaptureVoiceStop = () => invoke<string[]>("quick_capture_voice_stop");

/** 打开 Windows「语音」隐私设置（在线语音识别未开启时的一步恢复入口）。 */
export const quickCaptureOpenSpeechSettings = () =>
  invoke<void>("quick_capture_open_speech_settings");

export const onFocusQuickAdd = (cb: () => void): Promise<UnlistenFn> =>
  listen("focus-quick-add", () => cb());

// ── 快速捕获事件（v0.7）──
/** 捕获窗口被唤起（后端已 show）后触发：前端借此刷新状态、恢复草稿、聚焦输入框。 */
export const onQuickCaptureSummoned = (cb: () => void): Promise<UnlistenFn> =>
  listen("quick-capture-summoned", () => cb());

/** 捕获窗口被隐藏（用户关闭 / 成功后自动隐藏 / 失焦）。 */
export const onQuickCaptureHidden = (cb: () => void): Promise<UnlistenFn> =>
  listen("quick-capture-hidden", () => cb());

export const onQuickCaptureCreated = (
  cb: (payload: QuickCaptureCreatedEvent) => void,
): Promise<UnlistenFn> =>
  listen<QuickCaptureCreatedEvent>("quick-capture-created", (e) => cb(e.payload));

/** 应用退出前要求立即落盘草稿（窗口可能即将销毁）。 */
export const onCaptureFlushDraft = (cb: () => void): Promise<UnlistenFn> =>
  listen("capture-flush-draft", () => cb());

/** 临时识别结果（实时字幕，会被下一帧替换，不写入正文）。 */
export const onCaptureVoicePartial = (
  cb: (payload: CaptureVoiceText) => void,
): Promise<UnlistenFn> =>
  listen<CaptureVoiceText>("capture-voice-partial", (e) => cb(e.payload));

/** 定稿片段（前端追加进正文，草稿防抖负责落盘）。 */
export const onCaptureVoiceFinal = (
  cb: (payload: CaptureVoiceText) => void,
): Promise<UnlistenFn> =>
  listen<CaptureVoiceText>("capture-voice-final", (e) => cb(e.payload));

export const onCaptureVoiceStatus = (
  cb: (payload: CaptureVoiceStatus) => void,
): Promise<UnlistenFn> =>
  listen<CaptureVoiceStatus>("capture-voice-status", (e) => cb(e.payload));

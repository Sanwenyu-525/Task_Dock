// 手机本机草稿历史持久层：全部走 kv（novel.draftHistory.v1 / novel.draftHistorySettings.v1）。
// 不写业务表、不写 outbox、不进同步；解除配对 / 重置同步不清理这些键，与编辑草稿一致。
//
// 恢复流程的写盘约定：本模块只负责把「恢复前当前稿」备份为 before_restore 版本并返回目标版本；
// 编辑器正文（novel.editDrafts）由调用方在 onRestore 回调中写入，避免本模块反向依赖草稿表。
import { getSetting } from "./kv";
import type { SQLiteDatabase } from "expo-sqlite";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { connectionSignal, isConnectionCancelled, readToken, withSyncConnection } from "./syncConnection";
import type { NovelProgressPermit } from "./novelProgress";
import { NOVEL_EDIT_DRAFTS_KEY } from "./novels";
import { NOVEL_MIRROR_DESTINATION_KEY, novelDraftDestination, validNovelDraftDestination } from "../lib/sync/novelDraftDestination";
import { copyNovelLocalObject, isNovelLocalObject, mutateNovelLocalSlot, replaceNovelLocalRecord,
  type NovelLocalCasGuard, type NovelLocalObject } from "./novelLocalStore";
import { assertRawFields, DRAFT_FIELDS, localRawSlot } from "./novelLocalRawSlot";
import { readExactLegacyRestoreTargetInTx } from "./novelDraftHistoryRecovery";
import { newId } from "../lib/id";
import { normalizeNovelDraftContent } from "../lib/novelEditDrafts";
import {
  addDraftHistoryVersion,
  DEFAULT_DRAFT_HISTORY_SETTINGS,
  normalizeDraftHistoryMap,
  normalizeDraftHistorySettings,
  recomputeDraftDeltas,
  sortDraftHistoryDesc,
  validateDraftHistoryRestore,
  type AddDraftHistoryVersionResult,
  type DraftHistoryScope,
  type NovelDraftHistoryMap,
  type NovelDraftHistorySettings,
  type NovelDraftHistoryTrigger,
  type NovelDraftHistoryVersion,
} from "../lib/novelDraftHistory";

/** 历史版本 map 的 kv 键（按 projectId -> chapterId 分组）。 */
export const NOVEL_DRAFT_HISTORY_KEY = "novel.draftHistory.v1";
/** 自动留痕策略 kv 键。 */
export const NOVEL_DRAFT_HISTORY_SETTINGS_KEY = "novel.draftHistorySettings.v1";

/** 读取全部章节历史（损坏 JSON / 坏结构按空 map 处理，不抛错）。 */
export async function getNovelDraftHistoryMap(
  scope?: DraftHistoryScope,
): Promise<NovelDraftHistoryMap> {
  const raw = await getSetting(NOVEL_DRAFT_HISTORY_KEY);
  if (!raw) return {};
  try {
    return normalizeDraftHistoryMap(JSON.parse(raw), scope);
  } catch {
    return {};
  }
}

/** 读取某一章的历史版本（时间倒序）；不存在返回空数组。 */
export async function getChapterDraftHistory(
  projectId: string,
  chapterId: string,
): Promise<NovelDraftHistoryVersion[]> {
  if (!projectId || !chapterId) return [];
  const map = await getNovelDraftHistoryMap();
  return map[projectId]?.[chapterId] ?? [];
}

/** A chapter mutation must retain every raw legal version and opaque field.
 * Malformed or ambiguous entries in the targeted chapter fail closed; unrelated
 * chapters are left byte-for-byte in the decoded map and never normalized away. */
function chapterForMutation(prior: unknown, projectId: string, chapterId: string): {
  rawById: Map<string, NovelLocalObject>; versions: NovelDraftHistoryVersion[];
} {
  const rawById = new Map<string, NovelLocalObject>();
  if (prior === undefined) return { rawById, versions: [] };
  if (!Array.isArray(prior)) throw new Error("该章节的原有草稿历史结构异常，已保留原始数据");
  for (const entry of prior) {
    if (!isNovelLocalObject(entry) || typeof entry.id !== "string" || !entry.id || rawById.has(entry.id) ||
        (entry.projectId != null && entry.projectId !== "" && entry.projectId !== projectId) ||
        (entry.chapterId != null && entry.chapterId !== "" && entry.chapterId !== chapterId)) {
      throw new Error("该章节的原有草稿历史身份异常，已保留原始数据");
    }
    rawById.set(entry.id, entry);
  }
  // Reuse established content/date/trigger normalization. Temporary safe keys
  // do not reinterpret embedded IDs; missing legacy IDs are the current slot.
  const versions = (normalizeDraftHistoryMap({ p: { c: prior } }).p?.c ?? [])
    .map(version => ({ ...version, projectId, chapterId }));
  if (versions.length !== prior.length) {
    throw new Error("该章节的原有草稿历史数据异常，已保留原始数据");
  }
  return { rawById, versions };
}

function rawHistoryVersions(
  rawById: Map<string, NovelLocalObject>, versions: readonly NovelDraftHistoryVersion[],
  source?: { id: string; marker: HistoryRetentionMarker }, markSentId?: string,
): unknown[] {
  return versions.map(version => {
    const prior = rawById.get(version.id);
    // Preserve *every* original field of pre-existing records on append, even
    // derived statistics or unknown extensions. Readers recompute derived
    // deltas. Only an explicit exact send mark may change the selected row.
    if (prior) return version.id === markSentId ? Object.assign(copyNovelLocalObject(prior), { sentTag: true }) : prior;
    return source?.id === version.id ? { ...version, retentionSource: source.marker } : version;
  });
}

type HistoryVersionIdentity = Pick<NovelDraftHistoryVersion, "id" | "projectId" | "chapterId" | "title" | "content" | "savedAt" | "trigger">;
function immutableVersionIdentity(version: HistoryVersionIdentity): string {
  return JSON.stringify([version.id, version.projectId, version.chapterId, version.title,
    version.content, version.savedAt, version.trigger]);
}

/** Local-only source proof, frozen when the editor begins this operation.
 * No connection token is stored. Unknown/legacy records never acquire a
 * destination merely because a connection or equal project id now exists. */
export interface DraftHistoryOriginProof {
  readonly permit: NovelProgressPermit;
  readonly baseContent: string;
  readonly baseUpdatedAt: number;
  /** Snapshot actually saved before this operation (not history wall-clock). */
  readonly draftSavedAt?: number;
}

interface HistoryOrigin {
  version: 1;
  destination: string;
  projectId: string;
  chapterId: string;
  baseSha256: string;
  baseUpdatedAt: number;
}
interface HistoryRetentionMarker extends HistoryOrigin { recordSha256: string }
interface VerifiedHistorySource { origin: HistoryOrigin; guard: NovelLocalCasGuard }
const HISTORY_PROTECTED = "原有来源未核实的历史已保留；没有可安全替换的历史版本。若尚未达到每章50版，可提高留痕上限后重试";
const sha256 = (value: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, value);
const isSha256 = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

function liveProof(source: DraftHistoryOriginProof | undefined): source is DraftHistoryOriginProof {
  return !!source && source.permit.signal === connectionSignal() && !source.permit.signal.aborted &&
    !!novelDraftDestination(source.permit.connection) && typeof source.baseContent === "string" &&
    Number.isSafeInteger(source.baseUpdatedAt) && source.baseUpdatedAt >= 0;
}

/** Pin the real pairing during the local operation; no network. If a captured
 * operation is obsolete, it can still append unclaimed history into free
 * capacity, but cannot claim or prune records under a new connection. */
async function withHistorySource<T>(source: DraftHistoryOriginProof | undefined, use: (source?: DraftHistoryOriginProof) => Promise<T>): Promise<T> {
  if (!liveProof(source)) return use();
  const captured = { ...source, permit: { connection: { ...source.permit.connection }, signal: source.permit.signal } };
  try {
    return await withSyncConnection(captured.permit.signal, captured.permit.connection, async () => {
      const token = await readToken();
      return use(liveProof(captured) && token ? captured : undefined);
    });
  } catch (error) {
    if (isConnectionCancelled(error)) return use();
    throw error;
  }
}

/** Revalidate the actual read basis and draft in the independent writer.
 * SQL equality is also attached to the history CAS so a pull or new draft
 * arriving in the gap invalidates the claim before a record is evicted. */
async function verifyHistorySource(
  db: SQLiteDatabase, proof: DraftHistoryOriginProof | undefined, projectId: string, chapterId: string,
  title: string, content: string, requireExactSaved: boolean,
): Promise<VerifiedHistorySource | null> {
  if (!liveProof(proof)) return null;
  const destination = novelDraftDestination(proof.permit.connection)!;
  const draftRow = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv WHERE key=?", [NOVEL_EDIT_DRAFTS_KEY]);
  const rawDraft = draftRow?.value ?? null;
  let draft: unknown;
  try {
    const map = rawDraft === null ? {} : JSON.parse(rawDraft) as unknown;
    if (!isNovelLocalObject(map)) return null;
    const text = localRawSlot(rawDraft,[projectId,chapterId]).raw;
    if(text!==undefined) {
      assertRawFields(text,DRAFT_FIELDS);
      draft=JSON.parse(text);
    }
  } catch { return null; }
  if (proof.draftSavedAt === undefined) {
    // Manual snapshot/restore of the initially loaded (possibly edited in
    // memory) original is valid only if no unrelated local draft exists.
    if (requireExactSaved || draft !== undefined) return null;
  } else {
    if (!Number.isSafeInteger(proof.draftSavedAt) || proof.draftSavedAt <= 0 || !isNovelLocalObject(draft) ||
        draft.savedAt !== proof.draftSavedAt || draft.baseUpdatedAt !== proof.baseUpdatedAt ||
        draft.baseContent !== normalizeNovelDraftContent(proof.baseContent) ||
        typeof draft.title !== "string" || typeof draft.content !== "string") return null;
    if (requireExactSaved && (draft.title !== title.replace(/\s+/g, " ").trim() ||
        draft.content !== normalizeNovelDraftContent(content))) return null;
  }
  const metadata = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv WHERE key=?", ["sync.connection.v1"]);
  if (!metadata) return null;
  try {
    const connection = JSON.parse(metadata.value) as NovelProgressPermit["connection"];
    if (novelDraftDestination(connection) !== destination || connection.pairingId !== proof.permit.connection.pairingId) return null;
  } catch { return null; }
  const guard: NovelLocalCasGuard = {
    predicate: `EXISTS (SELECT 1 FROM kv WHERE key=? AND value=?) AND
      EXISTS (SELECT 1 FROM kv WHERE key=? AND value=?) AND
      EXISTS (SELECT 1 FROM novel_chapters c JOIN novel_projects p ON p.id=c.project_id
        WHERE p.id=? AND c.id=? AND p.status='active' AND p.deleted_at IS NULL AND c.deleted_at IS NULL
          AND c.updated_at=? AND c.content=?
          AND (c.volume_id IS NULL OR EXISTS (SELECT 1 FROM novel_volumes v
            WHERE v.id=c.volume_id AND v.project_id=p.id AND v.deleted_at IS NULL))) AND
      ${rawDraft === null ? "NOT EXISTS (SELECT 1 FROM kv WHERE key=?)" : "EXISTS (SELECT 1 FROM kv WHERE key=? AND value=?)"}`,
    params: ["sync.connection.v1", metadata.value, NOVEL_MIRROR_DESTINATION_KEY, destination,
      projectId, chapterId, proof.baseUpdatedAt, proof.baseContent, NOVEL_EDIT_DRAFTS_KEY,
      ...(rawDraft === null ? [] : [rawDraft])],
  };
  const matched = await db.getFirstAsync<{ valid: number }>(`SELECT 1 AS valid WHERE ${guard.predicate}`, guard.params);
  if (!matched || !liveProof(proof)) return null;
  const baseSha256 = await sha256(proof.baseContent);
  if (!liveProof(proof)) return null;
  return { guard, origin: { version: 1, destination, projectId, chapterId, baseSha256, baseUpdatedAt: proof.baseUpdatedAt } };
}

async function sameHistorySource(
  raw: NovelLocalObject | undefined, version: NovelDraftHistoryVersion, origin: HistoryOrigin | undefined,
): Promise<boolean> {
  const marker = raw?.retentionSource;
  if (!origin || !raw || raw.id !== version.id || raw.projectId !== version.projectId || raw.chapterId !== version.chapterId ||
      raw.title !== version.title || raw.content !== version.content || raw.savedAt !== version.savedAt || raw.trigger !== version.trigger ||
      !isNovelLocalObject(marker) || marker.version !== 1 ||
      validNovelDraftDestination(marker.destination) !== origin.destination || marker.projectId !== origin.projectId ||
      marker.chapterId !== origin.chapterId || !isSha256(marker.baseSha256) || !isSha256(marker.recordSha256) ||
      typeof marker.baseUpdatedAt !== "number" || !Number.isSafeInteger(marker.baseUpdatedAt) || marker.baseUpdatedAt < 0) return false;
  // Don't split a trusted source on every new pull, but do reject records
  // whose immutable identity/body was externally replaced or marker copied.
  return marker.recordSha256 === await sha256(immutableVersionIdentity(version));
}

interface RetainedAppend {
  result: AddDraftHistoryVersionResult | {added: false; reason: "protected_history"; version: null; versions: NovelDraftHistoryVersion[]};
  duplicateVersion?: NovelDraftHistoryVersion;
  marker?: { id: string; marker: HistoryRetentionMarker };
}

async function retainHistoryAppend(
  versions: NovelDraftHistoryVersion[], rawById: Map<string, NovelLocalObject>,
  input: Parameters<typeof addDraftHistoryVersion>[1], settings: NovelDraftHistorySettings, now: number,
  proof: VerifiedHistorySource | null, restoringTargetId?: string,
): Promise<RetainedAppend> {
  const candidate = addDraftHistoryVersion([], input, settings, now);
  if (!candidate.added) return { result: { ...candidate, versions } };
  const next = candidate.version;
  const latest = versions[0];
  if (latest?.content === next.content) {
    const same = latest.title === next.title && await sameHistorySource(rawById.get(latest.id), latest, proof?.origin);
    // Preserve ordinary content dedupe, but never use an unknown old record as
    // the verified recovery backup or the target of a new source's sent mark.
    if (!restoringTargetId || same) {
      return {result:{added:false,reason:"duplicate",version:null,versions}, ...(same ? {duplicateVersion:latest} : {})};
    }
  }
  const overflow = Math.max(0, versions.length + 1 - settings.maxVersions);
  const victims = new Set<string>();
  if (overflow > 0 && proof) {
    for (const version of [...versions].reverse()) {
      if (version.id !== restoringTargetId && await sameHistorySource(rawById.get(version.id), version, proof.origin)) {
        victims.add(version.id);
        if (victims.size >= overflow) break;
      }
    }
  }
  if (victims.size < overflow) {
    return {result:{added:false,reason:"protected_history",version:null,versions}};
  }
  const kept = recomputeDraftDeltas(sortDraftHistoryDesc([next, ...versions.filter(version => !victims.has(version.id))]));
  const retained = kept.find(version => version.id === next.id)!;
  const marker = proof ? { id: retained.id, marker: { ...proof.origin, recordSha256: await sha256(immutableVersionIdentity(retained)) } } : undefined;
  return {result:{added:true,version:retained,versions:kept}, ...(marker ? {marker} : {})};
}

async function settingsForMutation(db: SQLiteDatabase, provided?: NovelDraftHistorySettings): Promise<NovelDraftHistorySettings> {
  if (provided) return normalizeDraftHistorySettings(provided);
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv WHERE key=?", [NOVEL_DRAFT_HISTORY_SETTINGS_KEY]);
  try { return normalizeDraftHistorySettings(row ? JSON.parse(row.value) : null); }
  catch { return { ...DEFAULT_DRAFT_HISTORY_SETTINGS }; }
}

/** 读取留痕设置；损坏 / 缺省回落默认（每 3 分钟、最多 20 个）。 */
export async function getNovelDraftHistorySettings(): Promise<NovelDraftHistorySettings> {
  const raw = await getSetting(NOVEL_DRAFT_HISTORY_SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_DRAFT_HISTORY_SETTINGS };
  try {
    return normalizeDraftHistorySettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_DRAFT_HISTORY_SETTINGS };
  }
}

/** 保存留痕设置（白名单规范化后写盘），返回规范化结果。 */
export async function saveNovelDraftHistorySettings(
  settings: NovelDraftHistorySettings,
): Promise<NovelDraftHistorySettings> {
  const normalized = normalizeDraftHistorySettings(settings);
  return mutateNovelLocalSlot(NOVEL_DRAFT_HISTORY_SETTINGS_KEY, "历史设置", [], (prior) => ({
    kind: "replace", value: replaceNovelLocalRecord(prior, normalized, ["autoIntervalMin", "maxVersions"]),
    result: () => normalized,
  }));
}

export interface RecordNovelDraftHistoryInput {
  projectId: string;
  chapterId: string;
  title: string;
  content: string;
  trigger: NovelDraftHistoryTrigger;
  savedAt?: number;
  /** 发送前快照可直接带已发送标记；普通留痕默认 false。 */
  sentTag?: boolean;
  /** 调用方已持有设置时传入，避免重复读 kv。 */
  settings?: NovelDraftHistorySettings;
  now?: number;
  /** Actual editor source; omitted/obsolete proofs never authorize pruning. */
  source?: DraftHistoryOriginProof;
}

export type RecordNovelDraftHistoryResult = RetainedAppend["result"] & {
  settings: NovelDraftHistorySettings;
  /** Exact same-source duplicate, only if verified; never infer from versions[0]. */
  duplicateVersion?: NovelDraftHistoryVersion;
};

/**
 * 追加一条历史版本（自动 / 手动 / 发送前）。
 * 内容与最近一版相同或正文非法时不写盘，返回 added=false 与原因。
 */
export async function recordNovelDraftHistoryVersion(
  input: RecordNovelDraftHistoryInput,
): Promise<RecordNovelDraftHistoryResult> {
  if (!input.projectId || !input.chapterId) {
    return { added: false, reason: "invalid", version: null, versions: [],
      settings: input.settings ?? await getNovelDraftHistorySettings() };
  }
  const id = newId("dh");
  const now = input.now ?? Date.now();
  return withHistorySource(input.source, source => mutateNovelLocalSlot<RecordNovelDraftHistoryResult>(NOVEL_DRAFT_HISTORY_KEY, "草稿历史",
    [input.projectId, input.chapterId], async (prior, db) => {
      const settings = await settingsForMutation(db, input.settings);
      const { rawById, versions } = chapterForMutation(prior, input.projectId, input.chapterId);
      if (rawById.has(id)) throw new Error("历史版本标识冲突，请重试；原有历史未覆盖");
      let proof = await verifyHistorySource(db, source, input.projectId, input.chapterId, input.title, input.content,
        input.trigger === "auto" || input.trigger === "before_send");
      const draft = {
        id, projectId: input.projectId, chapterId: input.chapterId,
        title: input.title, content: input.content, savedAt: input.savedAt,
        trigger: input.trigger, sentTag: input.sentTag,
      };
      let plan = await retainHistoryAppend(versions, rawById, draft, settings, now, proof);
      if (proof && !liveProof(source)) {
        proof = null;
        plan = await retainHistoryAppend(versions, rawById, draft, settings, now, null);
      }
      const { result, duplicateVersion, marker } = plan;
      const withSettings = { ...result, settings, ...(duplicateVersion && liveProof(source) ? {duplicateVersion} : {}) };
      return result.added ? { kind: "replace", value: rawHistoryVersions(rawById, result.versions, marker),
        ...(proof ? {guard:proof.guard} : {}), result: () => withSettings }
        : { kind: "keep", ...(proof && duplicateVersion ? {guard:proof.guard} : {}), result: () => withSettings };
    }, "recompute"));
}

/**
 * 给最近一次发送的版本打「已发送到电脑」标记。
 * targetId 优先精确匹配；显式 savedAt 只允许唯一匹配。二者都缺省时
 * 保留最近 before_send（再退化最近版本）的旧语义，时间并列则拒绝。
 * 指定版本不存在或已裁剪时返回 null，不写其它版本。
 */
export async function markNovelDraftHistorySent(
  projectId: string,
  chapterId: string,
  savedAt?: number,
  targetId?: string,
  expected?: { title: string; content: string },
): Promise<NovelDraftHistoryVersion | null> {
  if (!projectId || !chapterId) return null;
  let selected: { id: string; fingerprint: string } | null | undefined;
  return mutateNovelLocalSlot<NovelDraftHistoryVersion | null>(NOVEL_DRAFT_HISTORY_KEY, "草稿历史",
    [projectId, chapterId], (prior) => {
      const { rawById, versions } = chapterForMutation(prior, projectId, chapterId);
      if (selected === undefined) {
        // Exact version ID is authoritative. Legacy calls retain the original
        // timestamp/fallback policy, but ambiguous same-millisecond IDs never
        // silently mark an arbitrary manuscript.
        let target: NovelDraftHistoryVersion | undefined;
        if (targetId !== undefined) target = versions.find(version => version.id === targetId);
        else if (savedAt !== undefined) {
          if (!Number.isFinite(savedAt) || savedAt <= 0) throw new Error("历史版本时间不合法，请重新核对发送记录");
          const timed = versions.filter(version => version.savedAt === savedAt);
          if (timed.length > 1) throw new Error("同一时间有多个历史版本，请重新核对发送记录");
          target = timed[0];
        } else {
          const beforeSend = versions.filter(version => version.trigger === "before_send");
          const candidates = beforeSend.length ? beforeSend : versions;
          if (candidates.length > 1 && candidates[0].savedAt === candidates[1].savedAt) {
            throw new Error("同一时间有多个历史版本，请重新核对发送记录");
          }
          target = candidates[0];
        }
        selected = target ? { id: target.id, fingerprint: immutableVersionIdentity(target) } : null;
      }
      const target = selected ? versions.find(version => version.id === selected?.id) : undefined;
      if (!target) return { kind: "keep", result: () => null };
      if (immutableVersionIdentity(target) !== selected?.fingerprint || (expected && (
        target.title !== expected.title.replace(/\s+/g, " ").trim() ||
        target.content !== normalizeNovelDraftContent(expected.content)
      ))) throw new Error("该历史版本内容已变化，请重新核对发送记录");
      if (target.sentTag) return { kind: "keep", result: () => target };
      const marked = { ...target, sentTag: true };
      const next = versions.map(version => version.id === target.id ? marked : version);
      return { kind: "replace", value: rawHistoryVersions(rawById, next, undefined, target.id), result: () => marked };
    }, "recompute");
}

export interface RestoreNovelDraftHistoryInput {
  projectId: string;
  chapterId: string;
  /** 目标版本 id；与 targetSavedAt 二选一，优先 id。 */
  targetId?: string;
  targetSavedAt?: number;
  /** Exact previously displayed target. A confirmed UI restore must pass it
   * before backup creation or retention, not just compare the return value. */
  expectedTarget?: HistoryVersionIdentity;
  /** 恢复前的当前草稿（用于「恢复前备份」）。 */
  currentTitle: string;
  currentContent: string;
  currentSavedAt?: number;
  settings?: NovelDraftHistorySettings;
  now?: number;
  source?: DraftHistoryOriginProof;
}

export interface RestoreNovelDraftHistoryResult {
  ok: boolean;
  reason?: string;
  target: NovelDraftHistoryVersion | null;
  /** 恢复前备份版本；若当前稿与最近一版重复（去重）则为 null。 */
  backup: NovelDraftHistoryVersion | null;
  versions: NovelDraftHistoryVersion[];
}

/**
 * 恢复前备份 + 返回目标版本：
 * 1. 校验目标存在、正文非空且与当前稿不同；
 * 2. 把恢复前当前稿以 before_restore 追加进历史并落盘（与最近一版重复时去重，backup=null）；
 * 3. 返回 target，由调用方写编辑器草稿（onRestore）。原目标版本始终保留。
 */
export async function restoreNovelDraftHistoryVersion(
  input: RestoreNovelDraftHistoryInput,
): Promise<RestoreNovelDraftHistoryResult> {
  const failure = (versions: NovelDraftHistoryVersion[], reason: string): RestoreNovelDraftHistoryResult => ({
    ok: false, reason, target: null, backup: null, versions,
  });
  if (!input.projectId || !input.chapterId) return failure([], "未找到要恢复的版本");
  const expected = input.expectedTarget;
  if (expected && (expected.projectId !== input.projectId || expected.chapterId !== input.chapterId ||
      expected.id !== input.targetId || (input.targetSavedAt !== undefined && input.targetSavedAt !== expected.savedAt))) {
    return failure([], "所选历史版本已变化，请重新核对");
  }
  const expectedFingerprint = expected ? immutableVersionIdentity(expected) : null;
  const backupId = newId("dh");
  const now = input.now ?? Date.now();
  let selected: { id: string; fingerprint: string } | null | undefined;
  let selectedRaw:string|undefined;
  return withHistorySource(input.source, source => mutateNovelLocalSlot<RestoreNovelDraftHistoryResult>(NOVEL_DRAFT_HISTORY_KEY, "草稿历史",
    [input.projectId, input.chapterId], async (prior, db, priorRaw) => {
      const settings = await settingsForMutation(db, input.settings);
      const { rawById, versions } = chapterForMutation(prior, input.projectId, input.chapterId);
      if (selected === undefined) {
        const timed = input.targetId === undefined && typeof input.targetSavedAt === "number"
          ? versions.filter(version => version.savedAt === input.targetSavedAt) : [];
        if (timed.length > 1) return { kind: "keep", result: () => failure(versions, "同一时间有多个历史版本，请重新选择") };
        const original = input.targetId !== undefined ? versions.find(version => version.id === input.targetId) : timed[0];
        // Freeze the panel's actual preview, not whatever happens to occupy
        // this ID now. Reject before the backup plan can evict a verified row.
        if (expectedFingerprint !== null && (!original || immutableVersionIdentity(original) !== expectedFingerprint)) {
          return { kind: "keep", result: () => failure(versions, "所选历史版本已变化，请重新核对") };
        }
        selected = original ? { id: original.id, fingerprint: immutableVersionIdentity(original) } : null;
      }
      const target = selected ? versions.find(version => version.id === selected?.id) ?? null : null;
      if (target && immutableVersionIdentity(target) !== selected?.fingerprint) {
        return { kind: "keep", result: () => failure(versions, "所选历史版本已变化，请重新核对") };
      }
      const validation = validateDraftHistoryRestore(target, input.currentContent);
      if (!validation.ok || !target) return { kind: "keep", result: () => failure(versions, validation.reason ?? "未找到要恢复的版本") };
      const exactRaw=await readExactLegacyRestoreTargetInTx(db,priorRaw,input.projectId,input.chapterId,target.id);
      if(exactRaw===null) return {kind:"keep",result:()=>failure(versions,"所选版本无法核验，未恢复。请在本机资料恢复的历史版本中查看原始备份")};
      if(selectedRaw!==undefined&&exactRaw!==selectedRaw)
        return {kind:"keep",result:()=>failure(versions,"所选历史版本原始记录已变化，请重新核对")};
      selectedRaw=exactRaw;
      if (rawById.has(backupId)) throw new Error("历史备份标识冲突，请重试；原有历史未覆盖");
      let proof = await verifyHistorySource(db, source, input.projectId, input.chapterId, input.currentTitle, input.currentContent, false);
      const draft = {
        id: backupId, projectId: input.projectId, chapterId: input.chapterId,
        title: input.currentTitle, content: input.currentContent, savedAt: input.currentSavedAt, trigger: "before_restore" as const,
      };
      let plan = await retainHistoryAppend(versions, rawById, draft, settings, now, proof, target.id);
      if (proof && !liveProof(source)) {
        proof = null;
        plan = await retainHistoryAppend(versions, rawById, draft, settings, now, null, target.id);
      }
      const { result: backupResult, marker } = plan;
      if (!backupResult.added) {
        // A verified duplicate current manuscript is already backed up. An
        // unknown legacy record or exhausted protected budget is not approval
        // to overwrite the only current manuscript.
        const result = backupResult.reason === "duplicate"
          ? { ok: true, target, backup: null, versions } : failure(versions, backupResult.reason === "protected_history"
            ? `恢复前无法安全备份当前草稿，未恢复所选版本。${HISTORY_PROTECTED}` : "恢复前的当前草稿无法备份，未恢复所选版本");
        return { kind: "keep", ...(proof && backupResult.reason === "duplicate" ? {guard:proof.guard} : {}), result: () => result };
      }
      const result = { ok: true, target, backup: backupResult.version, versions: backupResult.versions };
      return { kind: "replace", value: rawHistoryVersions(rawById, backupResult.versions, marker),
        ...(proof ? {guard:proof.guard} : {}), result: () => result };
    }, "recompute"));
}

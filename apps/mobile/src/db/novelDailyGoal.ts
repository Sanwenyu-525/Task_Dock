// 手机端每日目标读取：从小说 companion 快照解析目标/休息日，并合并本机字数。
// 这里不持久化目标；目标唯一来源仍是电脑端 novel_companion。

import { getNovelCompanionSnapshot, type NovelCompanionSnapshotRow } from "./novels";
import type { SQLiteDatabase } from "expo-sqlite";
import { getNovelDailyWordsForCurrentMirror, withCurrentNovelMirrorReadSnapshot, readNovelProgressAtSnapshot,
  readNovelDailyWordsAtSnapshot, validNovelCalendarDay, type LocalNovelProgress, type NovelMirrorField } from "./novelProgress";
import { parseCompanionHandoff, type CompanionHandoff } from "../lib/novelHandoff";
import { isNovelLocalObject, type NovelLocalObject } from "./novelLocalStore";
import { AppError, isAppError } from "../lib/errors";
import {
  mergeLocalPhoneWords,
  getLocalDayKey,
  parseCompanionDailyGoal,
  type DailyGoal,
} from "../lib/novelDailyGoal";

export interface NovelDailyGoalView extends DailyGoal {
  /** 本机 KV 中今日净增字数（可能小于快照中的手机来源，合并时取 max）。 */
  localPhoneWords: number;
  snapshotGeneratedAt: number | null;
}

export async function getNovelDailyGoalView(
  projectId: string,
  now: number = Date.now(),
): Promise<NovelDailyGoalView | null> {
  if (!projectId) return null;

  let snapshot: NovelCompanionSnapshotRow | null = null;
  try {
    snapshot = await getNovelCompanionSnapshot(projectId);
  } catch {
    snapshot = null;
  }

  let payload: unknown = null;
  if (snapshot) {
    try {
      payload = JSON.parse(snapshot.payload);
    } catch {
      payload = null;
    }
  }
  const goal = payload ? parseCompanionDailyGoal(payload, now) : null;
  const localPhoneWords = await getNovelDailyWordsForCurrentMirror(projectId, now).catch(() => 0);

  if (!goal && localPhoneWords <= 0) return null;

  const merged = mergeLocalPhoneWords(goal, localPhoneWords, now);
  return {
    ...merged,
    localPhoneWords,
    snapshotGeneratedAt: snapshot?.generatedAt ?? null,
  };
}


/** The shelf takes these three fields from one committed local read snapshot.
 * A failed local position must not be passed as a confirmed null to the
 * computer-continuation decision; failed words must not be merged as zero. */
export type NovelShelfCompanionRead = {status:"unverified"} | {
  status:"ready";
  source:"local"|"mirror";
  destination:string|null;
  localProgress:NovelMirrorField<LocalNovelProgress|null>;
  handoff:NovelMirrorField<{handoff:CompanionHandoff;generatedAt:number|null}>;
  goal:NovelMirrorField<NovelDailyGoalView|null>;
};

interface ShelfSnapshot { data:NovelLocalObject; generatedAt:number }

function badSnapshot(): AppError {
  return new AppError("storage", "电脑接续快照无法核实，原有数据已保留");
}
function badHandoff(): AppError {
  return new AppError("storage", "电脑接力位置格式异常，不能确认接续位置");
}
function badGoal(): AppError {
  return new AppError("storage", "电脑每日目标或字数格式异常，不能确认今日统计");
}

async function field<T>(read: () => Promise<T> | T, label: string): Promise<NovelMirrorField<T>> {
  try { return {status:"ready",value:await read()}; }
  catch(error) { return {status:"failed",message:isAppError(error) ? error.message : `${label}读取失败，请重试`}; }
}

/** No duplicate companion query for goal versus handoff. Validate the envelope
 * once; legacy snapshots may lack projectId and optional newer fields. */
async function readShelfSnapshot(db:SQLiteDatabase,projectId:string):Promise<ShelfSnapshot|null> {
  const row = await db.getFirstAsync<{project_id:string;payload:string;generated_at:number}>(
    `SELECT project_id,payload,generated_at FROM novel_companion_snapshots WHERE project_id=? AND deleted_at IS NULL`,[projectId]);
  if (!row) return null;
  if (row.project_id !== projectId || typeof row.payload !== "string" ||
      !Number.isSafeInteger(row.generated_at) || row.generated_at < 0 || !Number.isFinite(new Date(row.generated_at).getTime())) throw badSnapshot();
  let data: unknown;
  try { data=JSON.parse(row.payload); } catch { throw badSnapshot(); }
  if (!isNovelLocalObject(data) || (data.projectId !== undefined && data.projectId !== projectId) ||
      (data.project_id !== undefined && data.project_id !== projectId)) throw badSnapshot();
  return {data,generatedAt:row.generated_at};
}

function section(data:NovelLocalObject,name:"handoff"|"dailyGoal",error:()=>AppError):NovelLocalObject|null {
  const top=data[name];
  if (top != null) {
    if (!isNovelLocalObject(top)) throw error();
    return top;
  }
  const settings=data.settings;
  if (settings != null && !isNovelLocalObject(settings)) {
    // Flat legacy handoff data can be valid without the modern settings map.
    if (name === "handoff" && (data.computer != null || data.phone != null)) return data;
    throw error();
  }
  const nested=isNovelLocalObject(settings) ? settings[name] : null;
  if (nested != null) {
    if (!isNovelLocalObject(nested)) throw error();
    return nested;
  }
  return name === "handoff" ? data : null;
}

function safeNumber(value:unknown,min:number,max:number): boolean {
  const number=typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) && Number.isSafeInteger(Math.floor(number)) && number>=min && number<=max;
}

function validateHandoffPosition(raw:unknown,parsed:CompanionHandoff["computer"]):void {
  if (raw == null) return; // real absent computer/phone position
  if (!isNovelLocalObject(raw) || !parsed || !parsed.chapterId) throw badHandoff();
  const paragraph=raw.paragraphIndex ?? raw.paragraph_index;
  if ((paragraph != null && !safeNumber(paragraph,0,1_000_000)) ||
      (raw.percent != null && !safeNumber(raw.percent,0,100)) ||
      (raw.mode != null && raw.mode !== "read" && raw.mode !== "edit")) throw badHandoff();
}

function readHandoff(snapshot:ShelfSnapshot|null):{handoff:CompanionHandoff;generatedAt:number|null} {
  if (!snapshot) return {handoff:parseCompanionHandoff(null),generatedAt:null};
  const raw=section(snapshot.data,"handoff",badHandoff)!;
  const handoff=parseCompanionHandoff(snapshot.data);
  validateHandoffPosition(raw.computer,handoff.computer);
  validateHandoffPosition(raw.phone,handoff.phone);
  // The shelf replaces snapshot chapters with its actual current directory.
  return {handoff,generatedAt:snapshot.generatedAt};
}

function checkWordField(words:NovelLocalObject,key:string,alias?:string):void {
  if (!(key in words) && (!alias || !(alias in words))) return; // older omitted fields
  const value=words[key] ?? (alias ? words[alias] : undefined);
  if (!safeNumber(value,0,Number.MAX_SAFE_INTEGER)) throw badGoal();
}

function readGoal(snapshot:ShelfSnapshot|null,localPhoneWords:number,now:number):NovelDailyGoalView|null {
  const raw=snapshot ? section(snapshot.data,"dailyGoal",badGoal) : null;
  if (raw) {
    const date=raw.date ?? raw.day;
    if (date != null && !validNovelCalendarDay(date)) throw badGoal();
    // Explicit unset target (null or old numeric zero) remains valid. Do not
    // turn an explicitly corrupt positive/negative target into "not set".
    const target=raw.target ?? raw.dailyTarget;
    if (target != null && !safeNumber(target,300,10_000) && target !== 0 && target !== "0") throw badGoal();
    const words=raw.todayWords ?? raw.words;
    if (words != null) {
      if (!isNovelLocalObject(words)) throw badGoal();
      checkWordField(words,"computer","computerWords");
      checkWordField(words,"phone","phoneWords");
      checkWordField(words,"total");
    }
    const rest=raw.restDays ?? raw.rest_days;
    if (rest != null && (!Array.isArray(rest) || rest.some(day=>!safeNumber(day,0,6) || !Number.isInteger(Number(day))))) throw badGoal();
    const isRest=raw.isRestDay ?? raw.is_rest_day;
    if (isRest != null && typeof isRest !== "boolean") throw badGoal();
  }
  let goal=raw && snapshot ? parseCompanionDailyGoal(snapshot.data,now) : null;
  // A valid legacy snapshot may omit the goal day. It can describe its own
  // generation day, not be silently carried over into a new local day.
  if (goal && !goal.date && snapshot) {
    if (snapshot.generatedAt > 0) goal={...goal,date:getLocalDayKey(snapshot.generatedAt)};
    else if (goal.todayWords.total > 0) throw badGoal();
  }
  if (!goal && localPhoneWords <= 0) return null; // confirmed absence, not failure
  return {...mergeLocalPhoneWords(goal,localPhoneWords,now),localPhoneWords,snapshotGeneratedAt:snapshot?.generatedAt ?? null};
}

/** Strict Shelf-only API. All fields come from one independent read snapshot;
 * genuine I/O of the snapshot itself rejects, while a single failed field
 * does not hide other confirmed data. Older tolerant APIs remain unchanged. */
export async function readNovelShelfCompanionForCurrentMirror(projectId:string,now:number=Date.now()):Promise<NovelShelfCompanionRead> {
  const result = await withCurrentNovelMirrorReadSnapshot(projectId,async context => {
    const localProgress = await field(()=>readNovelProgressAtSnapshot(context,projectId),"本机接力位置");
    const localWords = await field(()=>readNovelDailyWordsAtSnapshot(context,projectId,now),"本机每日字数");
    const snapshot = await field(()=>readShelfSnapshot(context.db,projectId),"电脑接续快照");
    const handoff = snapshot.status === "failed" ? snapshot : await field(()=>readHandoff(snapshot.value),"电脑接力位置");
    const goal = snapshot.status === "failed" ? snapshot : localWords.status === "failed" ? localWords
      : await field(()=>readGoal(snapshot.value,localWords.value,now),"每日写作目标");
    return {localProgress,handoff,goal};
  });
  return result.status === "unverified" ? result : {status:"ready",source:result.source,destination:result.destination,...result.value};
}

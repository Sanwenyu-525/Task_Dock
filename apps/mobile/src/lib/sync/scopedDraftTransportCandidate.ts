// Candidate-only v2 bridge. Nothing in the production scheduler/engine
// imports this file. It cannot acquire the engine's transport slot or create
// a client. Preflight is read-only; the isolated start adapter requires
// that exact round's authenticated client, then uses the existing one-shot
// claim and a single-op client invocation. Future integration must run
// inside the existing authenticated full round, with one-op v2 sends and a
// durable, mutually exclusive v1/v2 scope transition (not implemented here).
//
// A preflight snapshot is not a durable exclusion lock: a later v1 enqueue
// could occur during a network await. Never treat a candidate result as
// permission to activate production before that transition is implemented.
import type { SQLiteDatabase } from "expo-sqlite";
import { decodeUTF8 } from "tweetnacl-util";
import { getDatabase } from "../../db/database";
import { getSetting } from "../../db/kv";
import {
  readScopedDraftTransport, settleScopedDraftDelivery, claimAndStartScopedDraftDispatch, settleScopedDraftDispatch,
  type ScopedDraftReceiptSnapshot, type ScopedDraftTransportCandidate, type ScopedDraftDispatchIntent, type ScopedDraftStartedDispatch,
} from "../../db/novelScopedDraftOutbox";
import { NOVEL_DRAFT_OUTBOX_KEY } from "../../db/novels";
import { connectionSignal, withSyncConnection, type PairedConnection } from "../../db/syncConnection";
import { AppError } from "../errors";
import { AAD_PUSH, SYNC_ENVELOPE_VERSION } from "./crypto";
import { novelDraftDestination, validNovelDraftDestination } from "./novelDraftDestination";
import type { SyncClient } from "./client";
import { assertExactPushReceipt, assertUniquePushOperationIds, parsePushResult, type Op, type PushResult } from "./protocol";

// Existing Rust sync.rs/server/sync.rs SYNC_MAX_BODY applies to the encrypted
// JSON envelope, not just the clear patch. Match encryptEnvelope's actual
// 24-byte nonce + 16-byte secretbox tag + padded base64.
const MAX_WIRE_BODY_BYTES = 1024 * 1024;

export interface ScopedDraftCandidateRound {
  readonly mode: "full" | "pull_only";
  readonly signal: AbortSignal;
  readonly connection: PairedConnection;
  readonly traceId?: string;
}
type BlockReason = "pull_only" | "legacy_queue" | "legacy_receipt" | "legacy_conflict" |
  "payload_too_large" | "invalid_wire_identity";
export interface ScopedDraftReadyPlan {
  readonly status: "candidate";
  readonly candidate: ScopedDraftTransportCandidate;
  readonly wireBytes: number;
  /** Freeze the same non-secret connection identity and trace used for
   * sizing, final legacy preflight and the actual single request. */
  readonly round: ScopedDraftCandidateRound;
}
export type ScopedDraftCandidatePlan = ScopedDraftReadyPlan |
  Readonly<{ status: "blocked"; reason: BlockReason }>;

const blocked = (reason: BlockReason): ScopedDraftCandidatePlan => Object.freeze({status:"blocked",reason});
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value,key);
function current(signal:AbortSignal):void {
  if (signal.aborted || signal !== connectionSignal()) {
    throw new AppError("validation","配对已变化，草稿仍保留本机",undefined,"cancelled");
  }
}

/** Exact encrypted request size of the existing one-op client payload. No
 * allocation of a ciphertext, no truncation or splitting of frozen content. */
export function scopedDraftEnvelopeBytes(op: Readonly<Op>, deviceId: string, traceId?: string): number {
  const data = {device_id:deviceId,ops:[op],...(traceId?{traceId}:{})};
  const clearBytes = decodeUTF8(JSON.stringify({aad:AAD_PUSH,data})).length;
  const nonceAndJson = JSON.stringify({v:SYNC_ENVELOPE_VERSION,n:"A".repeat(32),d:""}).length;
  return nonceAndJson + 4 * Math.ceil((clearBytes + 16) / 3);
}

interface LegacyRow { op_id:string; payload:string }
function rawRow(value:string):Record<string,unknown>|null {
  try { const parsed:unknown=JSON.parse(value); return object(parsed)?parsed:null; }
  catch { return null; }
}
async function hasDuplicateKeys(db:SQLiteDatabase, value:string):Promise<boolean> {
  const duplicate=await db.getFirstAsync<{n:number}>(
    "SELECT COUNT(*) AS n FROM (SELECT parent,key FROM json_tree(?) WHERE typeof(key)='text' GROUP BY parent,key HAVING COUNT(*)>1)",
    [value],
  );
  return duplicate?.n!==0;
}

/**
 * Legacy targetId is a composite string. For the same physical target,
 * current/unknown destination or any unowned legacy conflict is a blocker;
 * do not infer identity by title or by a coincident project/chapter ID.
 * Known foreign destination evidence and protected v2 envelopes remain
 * untouched. Neither is promoted into the legacy sender.
 */
async function inspectLegacy(
  round: ScopedDraftCandidateRound, candidate: ScopedDraftTransportCandidate,
): Promise<BlockReason|null> {
  const {signal,connection}=round;
  const receipt=candidate.receipt,destination=receipt.destination;
  return withSyncConnection(signal,connection,async():Promise<BlockReason|null>=>{
    current(signal);
    const db=getDatabase();
    const rows=await db.getAllAsync<LegacyRow>(
      "SELECT op_id,payload FROM outbox WHERE entity='novel_draft' AND target_id=?",
      [candidate.row.targetId],
    );
    const provenForeign = new Set<string>();
    for (const row of rows) {
      const parsed=rawRow(row.payload);
      // Protected discriminators never qualify as legacy. Do not touch an
      // older v2 history/conflict or a future unsupported version.
      if (parsed && own(parsed,"scopedDraftVersion")) continue;
      const previous = parsed && validNovelDraftDestination(parsed.destination);
      if (!previous || previous === destination || await hasDuplicateKeys(db,row.payload)) return "legacy_queue";
      provenForeign.add(row.op_id);
    }

    const conflicts=await db.getAllAsync<{op_id:string}>(
      "SELECT op_id FROM sync_conflicts WHERE entity='novel_draft' AND target_id=?",
      [candidate.row.targetId],
    );
    // No physical row = no proof of a foreign source. Preserve the orphan.
    if (conflicts.some(row=>!provenForeign.has(row.op_id))) return "legacy_conflict";

    const saved=await getSetting(NOVEL_DRAFT_OUTBOX_KEY);
    if(saved!==null){
      // The legacy map never provided an authoritative ACK history. An
      // absent physical row is NOT evidence that its saved snapshot was
      // delivered. Read the actual raw slot, not the normalizing getter.
      const map=rawRow(saved);
      if(!map) return "legacy_receipt";
      if(await hasDuplicateKeys(db,saved)) return "legacy_receipt";
      if(own(map,receipt.projectId)){
        const book=map[receipt.projectId];
        if(!object(book)) return "legacy_receipt";
        if(own(book,receipt.chapterId)){
          const record=book[receipt.chapterId];
          if(!object(record)) return "legacy_receipt";
          const previous=validNovelDraftDestination(record.destination);
          if((own(record,"projectId") && record.projectId!==receipt.projectId) ||
            (own(record,"bookId") && record.bookId!==receipt.projectId) ||
            (own(record,"chapterId") && record.chapterId!==receipt.chapterId) ||
            !previous || previous===destination) return "legacy_receipt";
        }
      }
    }
    current(signal);
    return null;
  });
}

/** Read-only preflight. Restrict to the authenticated round source and caller
 * supplied exact, queued v2 receipt. Never infer a receipt from old v1 data,
 * an archive record, a project name, or a raw outbox payload. */
export async function planScopedDraftTransportCandidate(
  round:ScopedDraftCandidateRound, expected:ScopedDraftReceiptSnapshot,
):Promise<ScopedDraftCandidatePlan> {
  if(round.mode!=="full")return blocked("pull_only");
  const captured=Object.freeze({...round,connection:Object.freeze({...round.connection})});
  const {signal,connection}=captured;
  current(signal);
  if(expected.sourceSignal!==signal || expected.destination!==novelDraftDestination(connection) ||
    !connection.pairingId || expected.pairingId!==connection.pairingId){
    throw new AppError("validation","草稿来源与本轮同步不一致，原始记录已保留",undefined,"cancelled");
  }
  // This service acquires its own FIFO/SQLite source snapshot. Never nest
  // it inside withSyncConnection/withLocalConnectionQueue.
  const candidate=await readScopedDraftTransport(expected);
  current(signal);
  const op=candidate.op;
  // Rust stores the durable receipt ID trimmed. Do not send a frozen ID
  // whose physical identity would be changed by that normalization.
  if(op.op_id.trim()!==op.op_id || candidate.receipt.projectId.trim()!==candidate.receipt.projectId ||
    candidate.receipt.chapterId.trim()!==candidate.receipt.chapterId)return blocked("invalid_wire_identity");
  assertUniquePushOperationIds([op]);
  const wireBytes=scopedDraftEnvelopeBytes(op,connection.deviceId,captured.traceId);
  if(wireBytes>MAX_WIRE_BODY_BYTES)return blocked("payload_too_large");
  const legacy=await inspectLegacy(captured,candidate);
  current(signal);
  if(legacy)return blocked(legacy);
  return Object.freeze({status:"candidate",candidate,wireBytes,round:captured});
}

/** Only the actual authenticated client reply for this candidate belongs
 * here. Missing/overlapping/unknown IDs are not an ACK, not a conflict, and
 * never trigger a new operation. The durable inbox ACK does NOT mean that
 * the desktop accepted the draft into the novel正文 or that it is latest.
 *
 * Do NOT recheck a later legacy row at settlement: the response proves
 * this exact already-sent operation, even if new writes occurred meanwhile.
 * Production must prevent mixing v1/v2 before sending, not discard a real
 * received outcome after the fact.
 */
export async function settleScopedDraftTransportCandidate(plan:ScopedDraftReadyPlan,response:PushResult) {
  current(plan.candidate.receipt.sourceSignal);
  assertExactPushReceipt(response,[plan.candidate.op]);
  return settleScopedDraftDelivery(plan.candidate,response);
}

/** Future full-round owner must provide a same-source client whose first
 * fetch reaches the existing pinned transport synchronously. In particular,
 * the current engine client wraps fetch in a second local FIFO acquisition:
 * that deferred/reentrant client is NOT valid for this claim boundary.
 * This type describes the caller's obligation, not runtime proof of the
 * transport's internals; only an isolated integration can verify it. */
export type DirectScopedDraftRoundClient = Pick<SyncClient,"push">;
export interface ScopedDraftStartedPlan {
  readonly status:"started";
  readonly dispatch:ScopedDraftStartedDispatch;
}
export type ScopedDraftCandidateDispatch = ScopedDraftStartedPlan |
  Readonly<{status:"blocked";reason:BlockReason}>;

/** Candidate-only final handoff to the authenticated single-attempt client
 * owned by the same full round. No extra await before invoking client.push;
 * the source FIFO inside claimAndStart commits the claim before this call
 * and never holds the DB transaction waiting for the response.
 * The caller cannot substitute a cached arbitrary result for the real
 * dispatch promise. There is still NO production v1/v2 write exclusion
 * here: even this final check must be paired with that gate before wiring.
 */
export async function startScopedDraftTransportCandidate(
  plan:ScopedDraftReadyPlan,directRoundClient:DirectScopedDraftRoundClient,intent:ScopedDraftDispatchIntent,
):Promise<ScopedDraftCandidateDispatch> {
  const {candidate,round}=plan;
  current(round.signal);
  if(round.mode!=="full"||candidate.receipt.sourceSignal!==round.signal)
    throw new AppError("validation","草稿来源与本轮同步不一致，原始记录已保留",undefined,"cancelled");
  const bytes=scopedDraftEnvelopeBytes(candidate.op,round.connection.deviceId,round.traceId);
  if(bytes!==plan.wireBytes||bytes>MAX_WIRE_BODY_BYTES)return {status:"blocked",reason:"payload_too_large"};
  const legacy=await inspectLegacy(round,candidate);
  current(round.signal);
  if(legacy)return {status:"blocked",reason:legacy};
  const dispatch=await claimAndStartScopedDraftDispatch(candidate,intent,
    op=>directRoundClient.push([op],{traceId:round.traceId,singleAttempt:true}));
  return Object.freeze({status:"started",dispatch});
}

/** This is the isolated real-response candidate path. An empty/mismatched
 * response leaves the durable unknown claim in place. Do not resubmit or
 * generate a new ID merely because the response was not observable. */
export async function settleStartedScopedDraftCandidate(started:ScopedDraftStartedPlan) {
  const {dispatch}=started;
  if(!dispatch.invoked)return settleScopedDraftDispatch(dispatch);
  const parsed=parsePushResult(await dispatch.response,[dispatch.candidate.op]);
  assertExactPushReceipt(parsed,[dispatch.candidate.op]);
  // The service rechecks the original claim/response handle in its atomic
  // settlement; never bypass it with the low-level synthetic fixture path.
  return settleScopedDraftDispatch(dispatch);
}

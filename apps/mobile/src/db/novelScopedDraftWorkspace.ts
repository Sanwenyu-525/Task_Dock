// Candidate only: coherent one-chapter Reader/Editor view. Existing production
// v1 readers remain unchanged. No queue writes, transfer, v1 adoption or UI.
import {AppError} from "../lib/errors";
import {connectionSignal} from "./syncConnection";
import {withCurrentNovelMirrorSourceReadSnapshot} from "./novelProgress";
import {readScopedChapterWorkspaceAtSnapshot,type ScopedChapterWorkspaceReady,type ScopedChapterWorkspaceSnapshot} from "./novelScopedDrafts";
import {readScopedDraftReceiptAtSnapshot,type ScopedDraftReceiptSnapshot} from "./novelScopedDraftOutbox";

export type ScopedWorkspaceDelivery=
  |Readonly<{status:"not-applicable"|"unverified"}>
  |Readonly<{status:"verified";receipt:ScopedDraftReceiptSnapshot;
    relation:"none"|"exact-draft-version"|"older-version"|"draft-unverified"}>;
export type ScopedNovelChapterWorkspace=
  |Readonly<ScopedChapterWorkspaceReady&{delivery:ScopedWorkspaceDelivery}>
  |Extract<ScopedChapterWorkspaceSnapshot,{status:"missing"}>
  |Readonly<{status:"unverified";projectId:string;chapterId:string;sourceSignal:AbortSignal}>;
const current=(signal:AbortSignal)=>{
  if(signal.aborted||signal!==connectionSignal())throw new AppError("validation","配对已变化，请重新打开章节",undefined,"cancelled");
};

/** One actual committed-source snapshot for original, exact draft slot and
 * current pairing receipt. The receipt relation distinguishes a newer local
 * edit from a previously queued/received version; never infer auto consent. */
export async function readScopedNovelChapterWorkspace(projectId:string,chapterId:string,signal=connectionSignal()):Promise<ScopedNovelChapterWorkspace>{
  if(typeof projectId!=="string"||!projectId||typeof chapterId!=="string"||!chapterId)throw new AppError("validation","章节位置不合法");
  current(signal);
  const snapshot=await withCurrentNovelMirrorSourceReadSnapshot<ScopedNovelChapterWorkspace>(async context=>{
    const view=await readScopedChapterWorkspaceAtSnapshot(context,projectId,chapterId,signal);
    if(view.status!=="ready")return view;
    let delivery:ScopedWorkspaceDelivery;
    if(context.source==="local")delivery=Object.freeze({status:"not-applicable"});
    else{
      try{
        const receipt=await readScopedDraftReceiptAtSnapshot(context,projectId,chapterId,signal);
        const relation=!receipt.receipt?"none":view.draft.status==="unreadable"?"draft-unverified":
          view.draft.snapshot.versionToken===receipt.receipt.draftVersionToken?"exact-draft-version":"older-version";
        delivery=Object.freeze({status:"verified",receipt,relation});
      }catch(error){
        // Inconsistent/held/unconfirmed evidence is not a verified empty
        // receipt. The existing private archive can show historical evidence.
        if(!(error instanceof AppError)||(error.kind!=="storage"&&error.kind!=="conflict"))throw error;
        delivery=Object.freeze({status:"unverified"});
      }
    }
    current(signal);
    return Object.freeze({...view,delivery});
  },signal);
  current(signal);
  return snapshot.status==="ready"?snapshot.value:Object.freeze({status:"unverified",projectId,chapterId,sourceSignal:signal});
}

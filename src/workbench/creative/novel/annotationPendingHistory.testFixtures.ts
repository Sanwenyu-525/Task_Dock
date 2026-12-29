import type { PendingAction, PendingEntry, PendingScope } from "./novelPendingOperations";

const rows=new Map<string,Map<string,PendingEntry>>();
const generation="b".repeat(64);
export const resetJournalFixture=()=>rows.clear();
export const annotationTestJournal={
  async novelPendingList(scope:PendingScope) {
    return {protocol:1,scope,generation,olderCount:0,supportsRetain:true,items:[...(rows.get(JSON.stringify(scope))?.values() ?? [])]};
  },
  async novelPendingPrepare(scope:PendingScope,g:string,action:PendingAction,requestId:string,input:unknown) {
    const key=JSON.stringify(scope),entries=rows.get(key)??new Map<string,PendingEntry>();
    const entry={action,requestId,input,generation:g,digest:"a".repeat(64),currentGeneration:true,retained:false};
    entries.set(requestId,entry);rows.set(key,entries);return entry;
  },
  async novelPendingResolve(scope:PendingScope,_g:string,entry:PendingEntry) {
    rows.get(JSON.stringify(scope))?.delete(entry.requestId);
    return {status:"confirmed"};
  },
  async novelPendingRetain(scope:PendingScope,g:string,entry:PendingEntry) {
    const entries=rows.get(JSON.stringify(scope)),original=entries?.get(entry.requestId);
    if(!original || original.generation!==g || original.digest!==entry.digest || original.action!==entry.action)
      throw new Error("fixture exact retained decision mismatch");
    entries!.set(entry.requestId,{...original,retained:true});
    return {status:"retained",retainedAt:"2026-12-29T10:00:00+08:00",action:entry.action,requestId:entry.requestId,digest:entry.digest,generation:g};
  },
};

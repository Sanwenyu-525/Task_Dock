export function TimelineFormNotice({ dirty, missingVersion, conflict, behind, saving, onDiscard, onReload }: {
  dirty: boolean; missingVersion: boolean; conflict: boolean; behind: boolean; saving: boolean; onDiscard: () => void; onReload: () => Promise<void>;
}) {
  return <>
    {(missingVersion || conflict) && <div className="novel-banner novel-banner-warning" role="status">
      {missingVersion ? "缺少时间线版本，请重新读取后再修改。" : behind ? "写入已提交，尚未取得最新快照；请重新读取后继续。" : "时间线已更新，当前草稿已保留；请先复制需要的内容，再放弃修改以采用最新版本。"}
      <button type="button" className="novel-btn-ghost" disabled={saving} onClick={() => void onReload()}>重新读取时间线</button>
    </div>}
    {(dirty || (conflict && !behind)) && (
      <button type="button" className="novel-btn-ghost" disabled={saving || behind} onClick={onDiscard}>放弃修改</button>
    )}
  </>;
}

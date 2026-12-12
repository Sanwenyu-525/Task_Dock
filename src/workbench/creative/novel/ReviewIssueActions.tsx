function returnToIssueList(button: HTMLButtonElement) {
  const shell = button.closest(".novel-review-shell");
  const row = shell?.querySelector<HTMLButtonElement>(".novel-review-issue-row[aria-current=true]");
  if (!row) return;

  // 窄窗下分栏自身也会滚动。从内到外逐层校正，止于审校区，保留详情阅读位置。
  for (let parent = row.parentElement; parent && parent !== shell; parent = parent.parentElement) {
    if (parent.scrollHeight <= parent.clientHeight || !/^(auto|scroll|overlay)$/.test(getComputedStyle(parent).overflowY)) continue;
    const top = parent.getBoundingClientRect().top + parent.clientTop;
    const bottom = top + parent.clientHeight;
    const rect = row.getBoundingClientRect();
    if (rect.top < top) parent.scrollTop += rect.top - top;
    else if (rect.bottom > bottom) parent.scrollTop += rect.bottom - bottom;
  }
  row.focus({ preventScroll: true });
}

export function ReviewIssueActions({ archived, busy, onEdit }: {
  archived: boolean;
  busy: boolean;
  onEdit: () => void;
}) {
  return (
    <>
      <button type="button" className="novel-btn-ghost" aria-label="返回问题列表"
        onClick={(event) => returnToIssueList(event.currentTarget)}>
        返回列表
      </button>
      {!archived && (
        <button type="button" className="novel-btn" disabled={busy} onClick={onEdit}>
          编辑问题
        </button>
      )}
    </>
  );
}

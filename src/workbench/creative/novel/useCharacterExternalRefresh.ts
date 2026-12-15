import { useEffect, useRef, useState } from "react";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";

const EXTERNAL_KINDS = ["novel.character", "novel.worldview"];

/** 外部提交刷新列表；势力现名独立刷新，不能写入人物草稿或推进人物 revision。 */
export function useCharacterExternalRefresh(projectId: string, refreshList: () => Promise<unknown>, {
  dirty, creating, saving, relationBusy,
}: { dirty: boolean; creating: boolean; saving: boolean; relationBusy: boolean }) {
  const [nameRefreshKey, setNameRefreshKey] = useState(0);
  const pendingList = useRef(false);

  useEffect(() => { pendingList.current = false; }, [projectId]);
  useProjectOperationRefresh(projectId, EXTERNAL_KINDS, () => {
    setNameRefreshKey((value) => value + 1);
    if (dirty || creating) pendingList.current = true;
    else {
      pendingList.current = false;
      void refreshList();
    }
  }, saving || relationBusy);
  useEffect(() => {
    if (dirty || saving || creating || relationBusy || !pendingList.current) return;
    pendingList.current = false;
    void refreshList();
  }, [dirty, saving, creating, relationBusy, refreshList]);

  return nameRefreshKey;
}

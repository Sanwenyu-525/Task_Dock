import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../../../../lib/errors";
import { gameContentDesignVersionList } from "../ipc";
import type { GameContentDesignVersion } from "../types";

/** 当前对象的不可变快照供设计、测试和交接共享，查询随对象工作台卸载取消。 */
export function useObjectDesignVersions(projectId: string, objectId: string) {
  const [designVersions, setDesignVersions] = useState<
    GameContentDesignVersion[]
  >([]);
  const [designTotal, setDesignTotal] = useState(0);
  const [designLoading, setDesignLoading] = useState(true);
  const [designError, setDesignError] = useState<string | null>(null);
  const [designToken, setDesignToken] = useState(0);
  const refreshDesignVersions = useCallback(
    () => setDesignToken((n) => n + 1),
    [],
  );
  useEffect(() => {
    if (!objectId) {
      setDesignVersions([]);
      setDesignTotal(0);
      setDesignError(null);
      return;
    }
    let cancelled = false;
    setDesignLoading(true);
    setDesignError(null);
    gameContentDesignVersionList({ projectId, objectId, limit: 200 })
      .then((res) => {
        if (cancelled) return;
        setDesignVersions(res.versions);
        setDesignTotal(res.total);
      })
      .catch((cause) => {
        if (cancelled) return;
        setDesignVersions([]);
        setDesignTotal(0);
        setDesignError(errorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setDesignLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, objectId, designToken]);

  return {
    designVersions,
    designTotal,
    designLoading,
    designError,
    refreshDesignVersions,
  };
}
export type ObjectDesignVersions = ReturnType<typeof useObjectDesignVersions>;

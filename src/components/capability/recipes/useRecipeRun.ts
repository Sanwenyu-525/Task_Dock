//! 运行计划、一次性确认及后端运行观察。取消结果和终态只以后端回包为准。
import { useEffect, useRef, useState } from "react";
import {
  capabilityRecipeCancel, capabilityRecipePrepareRun,
  capabilityRecipeRun, capabilityRecipeRunGet, capabilityRecipeRuns,
  type CapabilityRecipe, type CapabilityRecipeApproval, type CapabilityRecipeRun,
  type CapabilityRecipeRunPage, type CapabilityRecipeRunPlan,
} from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import type { RecipeDraft } from "./useRecipeDraft";
import type { Translator } from "./shared";

export function useRecipeRun({ t, draft, savedRecipe, dirty, active, onError }: {
  t: Translator; draft: RecipeDraft | null; savedRecipe: CapabilityRecipe | null;
  dirty: boolean; active: boolean; onError: (error: string) => void;
}) {
  const [selectedProjectId, setProjectId] = useState("");
  const runProjectId = draft?.projectId || selectedProjectId;
  const [plan, setPlan] = useState<CapabilityRecipeRunPlan | null>(null);
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmIndex, setConfirmIndex] = useState(0);
  const [approvals, setApprovals] = useState<CapabilityRecipeApproval[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [runDetail, setRunDetail] = useState<CapabilityRecipeRun | null>(null);
  const [runs, setRuns] = useState<CapabilityRecipeRunPage | null>(null);
  const identity = JSON.stringify([draft, runProjectId, dirty]);
  const current = useRef(identity);
  current.current = identity;
  const planGeneration = useRef(0);
  const runRequest = useRef(0);
  const observationVersion = useRef(0);
  const cancelPending = useRef(false);
  const mounted = useRef(true);
  const running = runDetail?.status === "running" || !!runDetail?.steps.some((step) => step.status === "running");
  const confirmQueue = confirming ? plan?.steps.filter((step) => step.requiresConfirmation) ?? [] : [];

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; runRequest.current += 1; };
  }, []);

  useEffect(() => {
    planGeneration.current++;
    setPlan(null); setPrepareError(null); setConfirming(false); setApprovals([]); setConfirmIndex(0);
  }, [identity, active]);

  useEffect(() => {
    runRequest.current += 1;
    setRunDetail(null); setRuns(null); setProjectId("");
  }, [draft?.id]);

  useEffect(() => {
    if (!active || !draft?.id) return;
    let alive = true;
    const id = draft.id;
    void capabilityRecipeRuns(id, 0, 20).then((page) => { if (alive) setRuns(page); }).catch((e) => { if (alive) onError(errorMessage(e)); });
    return () => { alive = false; };
  }, [active, draft?.id, onError]);

  useEffect(() => {
    if (!active || !runDetail?.id) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const id = runDetail.id;
    const request = ++runRequest.current;
    async function refresh() {
      if (cancelPending.current) {
        timer = setTimeout(refresh, 1000);
        return;
      }
      let observeAgain = true;
      const observation = observationVersion.current;
      try {
        const next = await capabilityRecipeRunGet(id);
        if (!alive || runRequest.current !== request || observation !== observationVersion.current || cancelPending.current) return;
        setRunDetail(next);
        observeAgain = next.status === "running" || next.steps.some((step) => step.status === "running");
        if (!observeAgain && draft?.id) {
          const page = await capabilityRecipeRuns(draft.id, 0, 20);
          if (alive && runRequest.current === request) setRuns(page);
        }
      } catch (e) {
        // 获取进度失败时继续只读观察已启动的运行。
        if (alive && runRequest.current === request && observation === observationVersion.current && !cancelPending.current) onError(errorMessage(e));
      } finally {
        if (alive && runRequest.current === request && observeAgain) timer = setTimeout(refresh, 1000);
      }
    }
    // 激活时立即核对，运行期间串行轮询，不重叠发请求。
    timer = setTimeout(refresh, 0);
    return () => { alive = false; clearTimeout(timer); };
  }, [active, runDetail?.id, draft?.id, onError]);

  async function executeRun(nextApprovals: CapabilityRecipeApproval[], checked: CapabilityRecipeRunPlan, requestIdentity: string) {
    if (!draft?.id || current.current !== requestIdentity || dirty) return;
    setBusy(true);
    try {
      const result = await capabilityRecipeRun(draft.id, runProjectId || null, nextApprovals, checked.recipeRevision);
      if (!mounted.current || current.current !== requestIdentity) return;
      setRunDetail(result);
      const page = await capabilityRecipeRuns(draft.id, 0, 20);
      if (mounted.current && current.current === requestIdentity) setRuns(page);
    } catch (e) { if (mounted.current && current.current === requestIdentity) onError(errorMessage(e)); }
    finally { if (mounted.current) setBusy(false); }
  }

  async function startRun() {
    if (!active || !draft?.id || running || preparing || busy) return;
    if (dirty) { setPrepareError(t("cap.recipe.saveBeforeRun")); return; }
    const requestIdentity = current.current;
    const preparedFor = planGeneration.current;
    setPreparing(true); setPrepareError(null);
    try {
      const checked = await capabilityRecipePrepareRun(draft.id, runProjectId || null);
      if (!mounted.current || planGeneration.current !== preparedFor) return;
      if (checked.recipeRevision !== savedRecipe?.recipeRevision) {
        setPrepareError(t("cap.recipe.versionChanged")); return;
      }
      setPlan(checked); setApprovals([]); setConfirmIndex(0);
      if (checked.blocked) return;
      if (checked.steps.some((step) => step.requiresConfirmation)) setConfirming(true);
      else await executeRun([], checked, requestIdentity);
    } catch (e) { if (mounted.current && planGeneration.current === preparedFor) setPrepareError(t("cap.recipe.prepareError", { error: errorMessage(e) })); }
    finally { if (mounted.current) setPreparing(false); }
  }

  function approveCurrent() {
    const step = confirmQueue[confirmIndex];
    if (!active || !step || !plan || dirty) return;
    const next = [...approvals, { index: step.index, authorizationId: step.authorizationId ?? "" }];
    if (confirmIndex + 1 < confirmQueue.length) { setApprovals(next); setConfirmIndex((index) => index + 1); }
    else { setConfirming(false); void executeRun(next, plan, current.current); }
  }

  async function openRun(id: string) {
    if (running) return;
    const request = ++runRequest.current;
    const recipeId = draft?.id;
    try {
      const result = await capabilityRecipeRunGet(id);
      if (request === runRequest.current && recipeId === draft?.id) setRunDetail(result);
    } catch (e) { if (request === runRequest.current) onError(errorMessage(e)); }
  }

  async function cancelRun() {
    if (!runDetail || busy) return;
    const id = runDetail.id;
    const request = runRequest.current;
    observationVersion.current += 1;
    cancelPending.current = true;
    setBusy(true);
    try {
      const result = await capabilityRecipeCancel(id);
      if (request !== runRequest.current) return;
      setRunDetail(result);
      if (draft?.id) {
        const page = await capabilityRecipeRuns(draft.id, 0, 20);
        if (request === runRequest.current) setRuns(page);
      }
    } catch (e) { if (request === runRequest.current) onError(errorMessage(e)); }
    finally { cancelPending.current = false; if (mounted.current) setBusy(false); }
  }

  return { runProjectId, setRunProjectId: setProjectId, plan, prepareError, preparing,
    busy, runs, runDetail, running, confirmQueue, confirmIndex, startRun, approveCurrent,
    cancelConfirm: () => { setConfirming(false); setApprovals([]); }, openRun, cancelRun };
}

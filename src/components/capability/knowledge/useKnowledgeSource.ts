//! 选中文档的来源检查与确认更新；不批量读取、不轮询、不在检查时改写快照。
import { useEffect, useRef, useState } from "react";
import {
  capabilityDocumentCheckSource,
  capabilityDocumentUpdateFromSource,
  type KnowledgeDocument,
  type KnowledgeDocumentDetail,
  type KnowledgeSourceCheck,
} from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { requestProjectId, type ScopeContext } from "./scope";

export interface SourceOrigin {
  context: ScopeContext;
  kbId: string;
  docId: string;
  generation: number;
}

interface Options {
  doc: KnowledgeDocumentDetail | null;
  context: ScopeContext;
  generation: number;
  enabled: boolean;
  mutating: boolean;
  isCurrent: (origin: SourceOrigin) => boolean;
  onUpdated: (document: KnowledgeDocument, origin: SourceOrigin) => Promise<void>;
  onError: (message: string) => void;
}

export default function useKnowledgeSource(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const mounted = useRef(true);
  const checkGeneration = useRef(0);
  const updateLock = useRef(false);
  const [checks, setChecks] = useState<{ context: ScopeContext; values: Record<string, KnowledgeSourceCheck> }>({
    context: options.context, values: {},
  });
  const [checking, setChecking] = useState<SourceOrigin | null>(null);
  const [updating, setUpdating] = useState(false);
  const [checkError, setCheckError] = useState<{ origin: SourceOrigin; message: string } | null>(null);
  const [review, setReview] = useState<{
    origin: SourceOrigin; title: string; check: KnowledgeSourceCheck; error: string | null;
  } | null>(null);

  const current = (origin: SourceOrigin) => mounted.current && latest.current.isCurrent(origin);
  const remember = (origin: SourceOrigin, result: KnowledgeSourceCheck) => {
    if (!current(origin)) return;
    setChecks((previous) => ({
      context: origin.context,
      values: { ...(previous.context === origin.context ? previous.values : {}), [result.docId]: result },
    }));
  };

  async function checkSource(forReview = false) {
    const { doc, context, generation, enabled, mutating } = latest.current;
    if (!doc || !enabled || mutating || (forReview && updateLock.current)) return;
    const origin = { context, generation, docId: doc.id, kbId: doc.kbId };
    if (!current(origin)) return;
    const request = ++checkGeneration.current;
    setChecking(origin);
    setCheckError(null);
    try {
      const result = await capabilityDocumentCheckSource(doc.id, requestProjectId(context));
      if (!current(origin) || request !== checkGeneration.current || result.docId !== doc.id) return;
      remember(origin, result);
      if (forReview && result.status === "changed" && result.sourceHash) {
        setReview({ origin, title: doc.title, check: result, error: null });
      }
    } catch (error) {
      if (current(origin) && request === checkGeneration.current) {
        const message = errorMessage(error);
        setCheckError({ origin, message });
        latest.current.onError(message);
      }
    } finally {
      if (mounted.current && request === checkGeneration.current) setChecking(null);
    }
  }

  async function updateSource() {
    if (!review || !current(review.origin) || updateLock.current || latest.current.mutating || !review.check.sourceHash) return;
    const target = review;
    updateLock.current = true;
    setUpdating(true);
    try {
      const document = await capabilityDocumentUpdateFromSource(
        target.origin.docId, target.check.sourceHash!, target.check.indexedHash,
        requestProjectId(target.origin.context),
      );
      if (current(target.origin)) {
        remember(target.origin, {
          ...target.check, status: "current", indexedHash: document.contentHash,
          sourceHash: document.contentHash, indexedAt: document.indexedAt,
          reasonCode: "current", reason: "",
        });
        setReview(null);
      }
      if (mounted.current) await latest.current.onUpdated(document, target.origin);
    } catch (error) {
      if (mounted.current) latest.current.onError(errorMessage(error));
      if (current(target.origin)) setReview({ ...target, error: errorMessage(error) });
    } finally {
      updateLock.current = false;
      if (mounted.current) setUpdating(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; checkGeneration.current += 1; };
  }, []);

  // 只检查当前成功载入的文档；正文先显示，检查结果异步到达。
  useEffect(() => {
    if (options.enabled && options.doc) void checkSource();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.context, options.doc?.id, options.doc?.contentHash, options.doc?.indexedAt, options.generation, options.enabled, options.mutating]);

  const sourceChecks = checks.context === options.context ? checks.values : {};
  const selectedCheck = options.doc ? sourceChecks[options.doc.id] : null;
  return {
    sourceChecks,
    sourceCheck: selectedCheck && selectedCheck.indexedHash === options.doc?.contentHash ? selectedCheck : null,
    checking: !!checking && current(checking),
    checkError: checkError && current(checkError.origin) ? checkError.message : null,
    updating,
    review: review && current(review.origin) ? review : null,
    check: () => checkSource(),
    viewChanges: () => checkSource(true),
    update: updateSource,
    cancelReview: () => { if (!updateLock.current) setReview(null); },
  };
}

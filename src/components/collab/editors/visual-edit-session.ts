import { useLayoutEffect, useRef } from "react";
import type { VisualDocument } from "../../../lib/collab";

export interface VisualDraftSnapshot {
  sourceContent: string;
  /** Controlled image preview bytes from the probe; never a persisted asset or local path. */
  previewImage?: { src: string; width: number; height: number };
}

export interface VisualEditSession {
  documentId: string;
  baseRevision: number;
  dirty: boolean;
  saving: boolean;
  readDraft: () => VisualDraftSnapshot;
  save: () => Promise<VisualDocument | null>;
  discard: () => Promise<VisualDocument>;
}

export type ReadVisualEditSession = () => VisualEditSession;
export type RegisterVisualEditSession = (read: ReadVisualEditSession | null) => void;
export interface VisualLeaveResult {
  proceed: boolean;
  document?: VisualDocument;
}
export type VisualEditGuard = (action: string) => Promise<VisualLeaveResult>;
export type VisualExportRequest = (format: "svg" | "json") => Promise<void>;

interface Options {
  doc: VisualDocument;
  dirty: boolean;
  busy: boolean;
  register?: RegisterVisualEditSession;
  readDraft: () => VisualDraftSnapshot;
  reset: (committed: VisualDocument) => void;
  persist: (base: VisualDocument) => Promise<VisualDocument>;
  reportBusy: (busy: boolean) => void;
  reportError: (error: unknown) => void;
  onSaved: (doc: VisualDocument) => void;
}

/** The editor owns its rich local state. This adapter owns only its committed revision and write lock. */
export function useVisualEditorSession(options: Options) {
  const current = useRef(options);
  current.current = options;
  const base = useRef(options.doc);
  const writeInFlight = useRef(false);
  const synchronized = useRef(false);
  const { doc, register } = options;

  useLayoutEffect(() => {
    const sameDocument = base.current.id === doc.id;
    // New server revisions do not rebase a live draft; saving with the old revision must conflict.
    if (sameDocument && current.current.dirty) return;
    if (synchronized.current && sameDocument && base.current.revision === doc.revision &&
      base.current.sourceContent === doc.sourceContent) return;
    synchronized.current = true;
    base.current = doc;
    current.current.reset(doc);
  }, [doc.id, doc.revision, doc.sourceContent]);

  const commands = useRef({
    save: async () => {
      const active = current.current;
      if (writeInFlight.current || active.busy) return null;
      if (!active.dirty) return base.current;
      writeInFlight.current = true;
      active.reportBusy(true);
      try {
        const saved = await active.persist(base.current);
        base.current = saved;
        active.reset(saved);
        active.onSaved(saved);
        return saved;
      } catch (error) {
        active.reportError(error);
        return null;
      } finally {
        writeInFlight.current = false;
        active.reportBusy(false);
      }
    },
    discard: async () => {
      const active = current.current;
      const latest = active.doc.revision >= base.current.revision ? active.doc : base.current;
      base.current = latest;
      active.reset(latest);
      return latest;
    },
    read: (): VisualEditSession => ({
      documentId: base.current.id,
      baseRevision: base.current.revision,
      dirty: current.current.dirty,
      saving: writeInFlight.current || current.current.busy,
      readDraft: current.current.readDraft,
      save: commands.current.save,
      discard: commands.current.discard,
    }),
  });

  useLayoutEffect(() => {
    register?.(commands.current.read);
    return () => register?.(null);
  }, [register]);

  return commands.current;
}

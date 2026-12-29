import { normalizeError } from "../../../lib/errors";

type ResearchSource = {
  linkId: string;
  noteId: string;
  noteRevision: number;
  sourceExcerpts: string[];
  appliedText: string;
};

const lf = (text: string) => text.replace(/\r\n?/g, "\n");

/** The returned record must describe this actual submission, not merely a target. */
export function matchesResearchSourceReceipt(value: unknown, source: ResearchSource): boolean {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<ResearchSource> & { id?: unknown; sourceAvailable?: unknown; createdAt?: unknown };
  return typeof row.id === "string" && Boolean(row.id.trim()) && typeof row.sourceAvailable === "boolean"
    && typeof row.createdAt === "string" && Boolean(row.createdAt.trim())
    && row.linkId === source.linkId && row.noteId === source.noteId && row.noteRevision === source.noteRevision
    && row.appliedText === lf(source.appliedText)
    && Array.isArray(row.sourceExcerpts) && row.sourceExcerpts.length === source.sourceExcerpts.length
    && row.sourceExcerpts.every((part, index) => part === lf(source.sourceExcerpts[index]));
}

export class ResearchSaveUnconfirmedError extends Error {
  constructor(message: string, readonly retry?: () => Promise<unknown>, readonly durable = false) { super(message); }
}

/** A frozen request can be repeated only when the actual scoped service positively
 * advertises request-ID support. The closure must never rebuild inputs/identity. */
export async function verifiedResearchSave<T>(send: () => Promise<T>, matches: (result: T) => boolean, supportsRequestId = false, canRetry?: () => Promise<boolean>): Promise<T> {
  const retry = supportsRequestId ? async () => {
    if(canRetry && !await canRetry()) throw new Error("当前对象或后端不支持安全重试，请先核对记录");
    return verifiedResearchSave(send,matches,true,canRetry);
  } : undefined;
  let value: T;
  try {
    value = await send();
  } catch (cause) {
    const error = normalizeError(cause);
    if (!error.legacy && ["CONFLICT", "VALIDATION_ERROR", "NOT_FOUND", "PERMISSION_DENIED", "PERMISSION_REQUIRED"].includes(error.code)) throw cause;
    throw new ResearchSaveUnconfirmedError(error.message, retry);
  }
  if (!matches(value)) throw new ResearchSaveUnconfirmedError("保存回执与本次提交不一致", retry);
  return value;
}

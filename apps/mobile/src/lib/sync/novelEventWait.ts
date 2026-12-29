// The wait route carries only a pinned, authenticated change hint, never content
// or a replacement data cursor. It is deliberately separate from the normal
// 5-second retrying client: the server holds this request for up to 12 seconds.
import type { PairedConnection } from "../../db/syncConnection";
import { AppError } from "../errors";
import type { FetchLike } from "./client";
import { normalizeTlsFingerprint } from "./pairing";
import { createSecureFetch } from "./secureFetch";

const WAIT_TIMEOUT_MS = 18_000;
const I64_MAX = "9223372036854775807";

export type NovelChangeWaitOutcome =
  | "changed" | "idle" | "unsupported" | "unavailable" | "rate_limited"
  | "unauthorized" | "blocked" | "cancelled" | "receipt_unsupported";

export function normalizeWaitSince(cursor: string): string | null {
  const value = cursor || "0";
  if (!/^(0|[1-9][0-9]{0,18})$/.test(value) ||
      (value.length === 19 && value > I64_MAX)) return null;
  return value;
}

export async function waitForNovelChange(
  connection: PairedConnection,
  token: string,
  cursor: string,
  signal: AbortSignal,
  fetchImpl?: FetchLike,
  draftReceiptVersion?:string,
  receiptOnly=false,
): Promise<NovelChangeWaitOutcome> {
  if (signal.aborted) return "cancelled";
  if(draftReceiptVersion!==undefined&&!/^[a-f0-9]{64}$/.test(draftReceiptVersion))return "blocked";
  if(receiptOnly&&(!draftReceiptVersion||cursor!=="0"))return "blocked";
  const since = normalizeWaitSince(cursor);
  const pin = normalizeTlsFingerprint(connection.tlsFingerprint);
  const baseUrl = connection.baseUrl.replace(/\/$/, "");
  if (!pin || !/^https:\/\//.test(baseUrl) || !/^[0-9a-f]{64}$/i.test(token)) return "blocked";
  // Existing pull accepts opaque cursors; only the optional wait route
  // requires a canonical i64 cursor. Never rewrite a client data cursor.
  if (since === null) return "unsupported";

  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, WAIT_TIMEOUT_MS);
  try {
    if (signal.aborted) return "cancelled";
    const fetch = fetchImpl ?? createSecureFetch({pin,timeoutMs:WAIT_TIMEOUT_MS});
    const response = await fetch(`${baseUrl}/v1/changes/wait?since=${since}`, {
      method: "GET", headers: {Accept:"application/json", Authorization:`Bearer ${token}`,
        ...(draftReceiptVersion?{"X-TaskDock-Draft-Receipt-Version":draftReceiptVersion}:{}),
        ...(receiptOnly?{"X-TaskDock-Draft-Receipt-Only":"1"}:{})},
      signal: controller.signal,
    });
    if (signal.aborted) return "cancelled";
    if (controller.signal.aborted) return "unavailable";
    if (response.status === 404 || response.status === 405 || response.status === 400) return "unsupported";
    if (response.status === 401) return "unauthorized";
    if (response.status === 403) return "blocked";
    if (response.status === 429) return "rate_limited";
    if (response.status === 503 || response.status >= 500) return "unavailable";
    if (!response.ok || response.status !== 200) return "blocked";
    let payload:unknown;
    try { payload=await response.json(); }
    catch {
      if(signal.aborted)return "cancelled";
      return controller.signal.aborted?"unavailable":"blocked";
    }
    if (signal.aborted) return "cancelled";
    if (controller.signal.aborted) return "unavailable";
    if(!payload||typeof payload!=="object"||Array.isArray(payload)||typeof (payload as {changed?:unknown}).changed!=="boolean")return "blocked";
    const result=payload as {changed:boolean;draftReceiptWatch?:unknown;draftReceiptOnly?:unknown};
    if(receiptOnly){
      if(result.draftReceiptWatch!==true||result.draftReceiptOnly!==true)return "receipt_unsupported";
      if(Object.keys(result).length!==3)return "blocked";
    }else if(draftReceiptVersion){
      if(Object.keys(result).length===1)return "receipt_unsupported";
      if(Object.keys(result).length!==2||result.draftReceiptWatch!==true)return "blocked";
    }else if(Object.keys(result).length!==1)return "blocked";
    return result.changed?"changed":"idle";
  } catch (error) {
    if (signal.aborted) return "cancelled";
    if (error instanceof AppError && ["tls_pin_mismatch","tls_handshake","insecure_transport"].includes(error.code ?? "")) return "blocked";
    return "unavailable";
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}

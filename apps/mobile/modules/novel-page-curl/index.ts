import { requireNativeViewManager, requireOptionalNativeModule, type NativeModule } from "expo-modules-core";
import type { Ref } from "react";
import type { ViewProps } from "react-native";

type Invalidated = { token: string; generation: string };
interface CurlNative extends NativeModule<{ onInvalidated: (event: Invalidated) => void }> {
  addListener(event: "onInvalidated", listener: (event: Invalidated) => void): { remove(): void };
  prepareOutgoingAsync(token: string, generation: string, readerTag: number, overlayTag: number,
    y: number, visibleHeight: number, paper: number, forward: boolean): Promise<boolean>;
  prepareTargetAsync(token: string, generation: string, y: number, visibleHeight: number, paper: number): Promise<boolean>;
  dragAsync(token: string, generation: string, progress: number, fingerY: number): Promise<boolean>;
  settleAsync(token: string, generation: string, complete: boolean, reduceMotion: boolean): Promise<boolean>;
  releaseAsync(token: string, generation: string): Promise<boolean>;
}

export interface NovelCurlSurfaceHandle { nativeTag: number | null }
interface SurfaceProps extends ViewProps { ref?: Ref<NovelCurlSurfaceHandle> }
const native = requireOptionalNativeModule<CurlNative>("TaskDockNovelPageCurl");
function getSurface() {
  if (!native || typeof native.prepareOutgoingAsync !== "function" ||
      typeof native.prepareTargetAsync !== "function" || typeof native.dragAsync !== "function" ||
      typeof native.settleAsync !== "function" || typeof native.releaseAsync !== "function") return null;
  try { return requireNativeViewManager<SurfaceProps>("TaskDockNovelPageCurl"); } catch { return null; }
}
export const NovelNativeCurlSurface = getSurface();
export const nativeNovelCurlAvailable = NovelNativeCurlSurface !== null;

async function safe(action: () => Promise<boolean>): Promise<boolean> {
  if (!nativeNovelCurlAvailable) return false;
  try { return await action() === true; } catch { return false; }
}

export function observeNovelCurlInvalidation(listener: (event: Invalidated) => void): (() => void) | null {
  if (!nativeNovelCurlAvailable || !native) return null;
  try {
    const subscription = native.addListener("onInvalidated", event => {
      if (event && typeof event.token === "string" && typeof event.generation === "string") listener(event);
    });
    return () => subscription.remove();
  } catch { return null; }
}

export function captureNovelCurlOutgoing(token: string, generation: string, readerTag: number, overlayTag: number,
  y: number, visibleHeight: number, paper: number, forward: boolean): Promise<boolean> {
  if (!Number.isSafeInteger(readerTag) || readerTag <= 0 || !Number.isSafeInteger(overlayTag) || overlayTag <= 0 ||
      !Number.isFinite(y) || !Number.isFinite(visibleHeight) || visibleHeight <= 0 || !Number.isInteger(paper)) return Promise.resolve(false);
  return safe(() => native!.prepareOutgoingAsync(token, generation, readerTag, overlayTag, y, visibleHeight, paper | 0, forward));
}
export function captureNovelCurlTarget(token: string, generation: string, y: number, visibleHeight: number, paper: number): Promise<boolean> {
  if (!Number.isFinite(y) || !Number.isFinite(visibleHeight) || visibleHeight <= 0 || !Number.isInteger(paper)) return Promise.resolve(false);
  return safe(() => native!.prepareTargetAsync(token, generation, y, visibleHeight, paper | 0));
}
export function dragNovelCurl(token: string, generation: string, progress: number, fingerY: number): Promise<boolean> {
  if (!Number.isFinite(progress) || !Number.isFinite(fingerY)) return Promise.resolve(false);
  return safe(() => native!.dragAsync(token, generation, progress, fingerY));
}
export function settleNovelCurl(token: string, generation: string, complete: boolean, reduceMotion: boolean): Promise<boolean> {
  return safe(() => native!.settleAsync(token, generation, complete, reduceMotion));
}
export function releaseNovelCurl(token: string, generation: string): Promise<boolean> {
  return safe(() => native!.releaseAsync(token, generation));
}

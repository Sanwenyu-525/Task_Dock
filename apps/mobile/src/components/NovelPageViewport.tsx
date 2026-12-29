// The one real Reader ScrollView stays mounted in all modes. This wrapper owns
// gesture/transition presentation only; the host is responsible for measured
// layout, exact scroll acknowledgements and existing source-progress writes.
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Animated, Easing, PanResponder, Pressable, processColor, StyleSheet, Text, View } from "react-native";
import {
  captureNovelCurlOutgoing, captureNovelCurlTarget, dragNovelCurl,
  nativeNovelCurlAvailable, NovelNativeCurlSurface, observeNovelCurlInvalidation,
  releaseNovelCurl, settleNovelCurl, type NovelCurlSurfaceHandle,
} from "../../modules/novel-page-curl";
import { executeReaderCurlTransaction, type ReaderCurlIntent } from "../lib/novelCurlTransaction";
import { useReduceMotion } from "../theme/MotionProvider";
import { useTheme } from "../theme/ThemeProvider";
import { font, radius, space } from "../theme/tokens";
import {
  makeReaderPageTurn,
  pageInteractionBlocked,
  readerPageSurface,
  readerPageSwipeDirection,
  readerPageTurnCanCommit,
  readerPageTurnConfirmed,
  shouldClaimReaderPageSwipe,
  type PageSwipeSample,
  type ReaderPageStateInput,
  type ReaderPageSurface,
  type ReaderPageTurn,
} from "../lib/novelPageInteraction";
import { AppIcon } from "./icons/AppIcon";

export interface ReaderPageTurnObservation {
  sourceKey: string;
  generation: string;
  observedTop: number;
}

export interface NovelPageContentContext {
  /** Combine this with existing selection-drag state in the real ScrollView. */
  scrollEnabled: boolean;
  /** Render as trailing spacer; exclude it from native content measurements
   * and existing progress denominator. Never write it into manuscript text. */
  tailPadding: number;
}

export interface NovelPageCurlHost {
  getNativeScrollTag: () => number | null;
  /** Speculative target scroll/readback only; no progress/anchor/session write.
   * Abort must cancel late work; a source change clears staging, never scrolls old content. */
  stage: (turn: ReaderPageTurn, signal: AbortSignal) => Promise<ReaderPageTurnObservation | null>;
  /** Commit exact target once, or restore exact original position without
   * progress writes. Hosts revalidate the transaction even for cleanup. */
  finish: (turn: ReaderPageTurn, intent: ReaderCurlIntent, signal: AbortSignal) => Promise<ReaderPageTurnObservation | null>;
}

type Props = Omit<ReaderPageStateInput, "reduceMotion" | "curlAvailable"> & {
  curlHost?: NovelPageCurlHost;
  blankColor?: string;
  renderContent: (context: NovelPageContentContext) => ReactNode;
  /** Must revalidate source/generation/state and return actual native scroll
   * readback for toTop. Abort means stop/ignore late completion, not commit. */
  onPageTurn: (turn: ReaderPageTurn, signal: AbortSignal) => Promise<ReaderPageTurnObservation | null>;
};

type CurlTurn = {
  token: string;
  wireGeneration: string;
  host: NovelPageCurlHost;
  intent: ReaderCurlIntent | null;
  resolveIntent?: (intent: ReaderCurlIntent) => void;
  prepared: boolean;
  finishing: boolean;
  progress: number;
  fingerY: number;
  revision: number;
  sentRevision: number;
  dragPromise: Promise<unknown> | null;
  captureFailed: boolean;
};
type ActiveTurn = { turn: ReaderPageTurn; controller: AbortController; sequence: number; curl?: CurlTurn };

function resolveCurlIntent(curl: CurlTurn, intent: ReaderCurlIntent) {
  if (curl.intent === null) {
    curl.intent = intent;
    curl.resolveIntent?.(intent);
  }
}

function bounded<T>(run: () => Promise<T>, controller: AbortController, timeout = 2500): Promise<T | null> {
  if (controller.signal.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function finish(value: T | null) {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      controller.signal.removeEventListener("abort", aborted);
      resolve(value);
    }
    function aborted() { finish(null); }
    controller.signal.addEventListener("abort", aborted, { once: true });
    timer = setTimeout(() => controller.abort(), timeout);
    void Promise.resolve().then(() => controller.signal.aborted ? null : run()).then(finish, () => finish(null));
  });
}

function surfaceLabel(surface: ReaderPageSurface): string {
  if (surface.status === "paged") return `${surface.pageIndex + 1} / ${surface.plan.pages.length} 页`;
  if (surface.status === "scroll") return "";
  switch (surface.reason) {
    case "measurement": return "正在排版";
    case "alignment": return "正在定位";
    case "temporarily-suspended": return "暂用滚动";
    case "unavailable": return "精确排版不可用 · 滚动";
  }
}

export function NovelPageViewport(props: Props) {
  const { tokens } = useTheme();
  const reduceMotion = useReduceMotion();
  const [nativePaperFailed, setNativePaperFailed] = useState(false);
  const curlAvailable = nativeNovelCurlAvailable && !!props.curlHost && !nativePaperFailed;
  const surface = readerPageSurface({ ...props, reduceMotion, curlAvailable });
  const current = useRef({ props, surface, reduceMotion, curlAvailable });
  current.current = { props, surface, reduceMotion, curlAvailable };
  const nativeSurface = useRef<NovelCurlSurfaceHandle | null>(null);
  const viewport = useRef<ComponentRef<typeof View>>(null);
  const viewportTop = useRef<number | null>(null);
  const x = useRef(new Animated.Value(0)).current;
  const active = useRef<ActiveTurn | null>(null);
  const sequence = useRef(0);
  const mounted = useRef(true);
  const touchStart = useRef(0);
  const claimedDirection = useRef<-1 | 1 | null>(null);
  const drag = useRef<{ sourceKey: string; generation: string } | null>(null);
  const [busy, setBusy] = useState(false);

  function resetTransform() {
    x.stopAnimation();
    x.setValue(0);
  }

  function invalidate() {
    sequence.current++;
    const running = active.current;
    running?.controller.abort();
    if (running?.curl) {
      resolveCurlIntent(running.curl, "cancel");
      // Keep the single transaction lock until release/rollback has finished.
      // No second native overlay may race with a speculative scroll.
    } else {
      active.current = null;
    }
    drag.current = null;
    resetTransform();
    if (mounted.current && !running?.curl) setBusy(false);
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      invalidate();
    };
  }, []);

  const blocked = pageInteractionBlocked(props.blockers);
  // A chapter/metric/mode change cancels old async commits, not reuse the
  // previous page number; host will re-align its source anchor in new layout.
  useEffect(() => invalidate(), [props.activeSourceKey, props.activeGeneration, props.mode, blocked, reduceMotion]);
  useEffect(() => { setNativePaperFailed(false); }, [props.activeSourceKey, props.activeGeneration, props.mode]);
  useEffect(() => observeNovelCurlInvalidation(event => {
    const request = active.current;
    if (request?.curl && event.token === request.curl.token && event.generation === request.curl.wireGeneration) {
      request.controller.abort();
      resolveCurlIntent(request.curl, "cancel");
    }
  }) ?? undefined, []);

  function isCurrent(request: ActiveTurn) {
    const live = current.current;
    return mounted.current && active.current === request && sequence.current === request.sequence &&
      !request.controller.signal.aborted && request.turn.sourceKey === live.props.activeSourceKey &&
      request.turn.generation === live.props.activeGeneration &&
      !pageInteractionBlocked(live.props.blockers) && live.props.mode === request.turn.requestedMode &&
      request.turn.effectiveMode === (live.reduceMotion || live.props.mode === "instant" ? "instant" :
        live.props.mode === "curl" && live.curlAvailable ? "curl" : "slide");
  }

  function animateTo(value: number, duration: number): Promise<boolean> {
    return new Promise(resolve => {
      Animated.timing(x, {
        toValue: value, duration, easing: Easing.out(Easing.cubic), useNativeDriver: true,
      }).start(({ finished }) => resolve(finished));
    });
  }

  function flushCurlDrag(request: ActiveTurn) {
    const curl = request.curl;
    if (!curl || !curl.prepared || curl.finishing || curl.dragPromise || !isCurrent(request) ||
        curl.sentRevision === curl.revision) return;
    curl.sentRevision = curl.revision;
    const sent = bounded(() => dragNovelCurl(curl.token, curl.wireGeneration, curl.progress, curl.fingerY), new AbortController(), 1200);
    curl.dragPromise = sent;
    void sent.then(ok => {
      if (!ok && isCurrent(request)) {
        curl.captureFailed = true;
        request.controller.abort();
        resolveCurlIntent(curl, "cancel");
      }
    }).finally(() => {
      if (curl.dragPromise === sent) curl.dragPromise = null;
      flushCurlDrag(request);
    });
  }

  function startCurl(turn: ReaderPageTurn, initialIntent: ReaderCurlIntent | null) {
    const start = current.current;
    const host = start.props.curlHost;
    const tag = nativeSurface.current?.nativeTag;
    const color = processColor(start.props.blankColor ?? tokens.cardSolid);
    const readerTag = host?.getNativeScrollTag();
    if (active.current || !host || !start.curlAvailable || !tag || !readerTag ||
        typeof color !== "number" || start.surface.status !== "paged" ||
        !readerPageTurnCanCommit(turn, start.surface)) {
      setNativePaperFailed(true);
      resetTransform();
      return;
    }
    const plan = start.surface.plan;
    const seq = ++sequence.current;
    // Opaque per-turn native identity; do not send chapter text or source keys.
    const token = `page-${Date.now()}-${seq}`;
    const curl: CurlTurn = {
      token, wireGeneration: token, host, intent: initialIntent,
      prepared: false, finishing: false, progress: 0, fingerY: .5,
      revision: 0, sentRevision: -1, dragPromise: null, captureFailed: false,
    };
    const request: ActiveTurn = { turn, curl, controller: new AbortController(), sequence: seq };
    active.current = request;
    drag.current = null;
    setBusy(true);
    viewport.current?.measureInWindow((_left, top) => { viewportTop.current = top; });
    const sameLayout = () => mounted.current && current.current.props.activeSourceKey === turn.sourceKey &&
      current.current.props.activeGeneration === turn.generation;
    const waitForIntent = () => new Promise<ReaderCurlIntent>(resolve => {
      if (curl.intent !== null) resolve(curl.intent);
      else if (request.controller.signal.aborted) resolve("cancel");
      else {
        curl.resolveIntent = resolve;
        request.controller.signal.addEventListener("abort", () => resolveCurlIntent(curl, "cancel"), { once: true });
      }
    });
    void executeReaderCurlTransaction({
      turn, signal: request.controller.signal, sameLayout,
      eligible: () => isCurrent(request) && !request.controller.signal.aborted,
      captureOutgoing: async () => {
        const ok = await bounded(() => captureNovelCurlOutgoing(token, curl.wireGeneration, readerTag, tag,
          turn.fromTop, plan.pages[turn.fromIndex].visibleHeight, color, turn.direction > 0), request.controller);
        if (!ok) curl.captureFailed = true;
        return ok === true;
      },
      stage: () => bounded(() => host.stage(turn, request.controller.signal), request.controller),
      captureTarget: async () => {
        const ok = await bounded(() => captureNovelCurlTarget(token, curl.wireGeneration, turn.toTop,
          plan.pages[turn.toIndex].visibleHeight, color), request.controller);
        if (!ok) curl.captureFailed = true;
        return ok === true;
      },
      onPrepared: () => { curl.prepared = true; flushCurlDrag(request); },
      waitForIntent,
      settle: async complete => {
        curl.finishing = true;
        if (curl.dragPromise) await curl.dragPromise;
        // Apply last gesture sample before native settle; only one drag call
        // is in flight, and no late drag can interfere with settling.
        if (!request.controller.signal.aborted && curl.prepared) {
          await bounded(() => dragNovelCurl(token, curl.wireGeneration, curl.progress, curl.fingerY), new AbortController(), 1200);
        }
        const local = new AbortController();
        return (await bounded(() => settleNovelCurl(token, curl.wireGeneration, complete,
          current.current.reduceMotion || request.controller.signal.aborted), local)) === true;
      },
      finish: intent => {
        // Rollback can be required after original gesture cancellation. Use
        // a new bounded cleanup signal, but host must revalidate source/gen.
        const local = new AbortController();
        const abortCommit = () => local.abort();
        if (intent === "commit") {
          if (request.controller.signal.aborted) return Promise.resolve(null);
          request.controller.signal.addEventListener("abort", abortCommit, { once: true });
        }
        return bounded(() => host.finish(turn, intent, local.signal), local).finally(() => {
          request.controller.signal.removeEventListener("abort", abortCommit);
        });
      },
      release: () => bounded(() => releaseNovelCurl(token, curl.wireGeneration), new AbortController()),
    }).finally(() => {
      if (active.current !== request) return;
      active.current = null;
      resetTransform();
      if (mounted.current) {
        setBusy(false);
        if (curl.captureFailed && sameLayout()) setNativePaperFailed(true);
      }
    });
  }

  async function turnPage(direction: -1 | 1) {
    if (active.current) return;
    const start = current.current;
    const turn = makeReaderPageTurn(start.surface, direction);
    if (!turn || start.surface.status !== "paged") {
      resetTransform();
      return;
    }
    if (turn.effectiveMode === "curl") {
      startCurl(turn, "commit");
      return;
    }
    const request: ActiveTurn = { turn, controller: new AbortController(), sequence: ++sequence.current };
    const width = start.surface.plan.viewport.width;
    active.current = request;
    drag.current = null;
    setBusy(true);
    try {
      if (turn.effectiveMode === "slide") {
        const finished = await animateTo(-direction * width, 135);
        if (!finished || !isCurrent(request)) return;
      } else {
        resetTransform();
      }
      if (!readerPageTurnCanCommit(turn, current.current.surface) || !isCurrent(request)) return;
      // Stay offscreen during scroll; no cross-source duplicate text surface.
      let timer: ReturnType<typeof setTimeout> | undefined;
      let cancelWait: (() => void) | undefined;
      const stopped = new Promise<null>(resolve => {
        cancelWait = () => resolve(null);
        request.controller.signal.addEventListener("abort", cancelWait, { once: true });
        timer = setTimeout(() => request.controller.abort(), 2500);
      });
      let observation: ReaderPageTurnObservation | null;
      try {
        observation = await Promise.race([
          current.current.props.onPageTurn(turn, request.controller.signal), stopped,
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        if (cancelWait) request.controller.signal.removeEventListener("abort", cancelWait);
      }
      if (!observation || !isCurrent(request) || !readerPageTurnConfirmed(turn, observation)) return;
      if (turn.effectiveMode === "slide") {
        // Only the actual destination page enters after readback. There is no
        // duplicated paragraph/selection tree or fake screenshot.
        x.setValue(direction * width);
        await animateTo(0, 155);
      }
    } catch {
      // Host owns factual error feedback and progress; never report success
      // from animation completion or retry an ambiguous side effect.
    } finally {
      if (active.current === request) {
        active.current = null;
        resetTransform();
        if (mounted.current) setBusy(false);
      }
    }
  }

  const turnRef = useRef(turnPage);
  turnRef.current = turnPage;
  const curlRef = useRef(startCurl);
  curlRef.current = startCurl;

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponderCapture: () => {
      touchStart.current = Date.now();
      claimedDirection.current = null;
      drag.current = null;
      return false; // paragraph press and long-press retain their normal owner
    },
    onMoveShouldSetPanResponderCapture: (_event, state) => {
      const s = current.current.surface;
      const sample: PageSwipeSample = {
        dx: state.dx, dy: state.dy, elapsedMs: Date.now() - touchStart.current,
        touches: state.numberActiveTouches,
      };
      if (active.current || s.status !== "paged" ||
          !shouldClaimReaderPageSwipe(sample, pageInteractionBlocked(current.current.props.blockers))) return false;
      const direction = state.dx < 0 ? 1 : -1;
      // At first/last page no phantom chapter change or consumed edge swipe.
      claimedDirection.current = makeReaderPageTurn(s, direction) ? direction : null;
      return claimedDirection.current !== null;
    },
    onPanResponderGrant: () => {
      const s = current.current.surface;
      if (s.status !== "paged" || active.current) return;
      if (s.effectiveMode === "curl") {
        const direction = claimedDirection.current;
        const turn = direction === null ? null : makeReaderPageTurn(s, direction);
        if (turn) curlRef.current(turn, null);
        return;
      }
      drag.current = { sourceKey: s.plan.sourceKey, generation: s.plan.generation };
      resetTransform();
    },
    onPanResponderMove: (_event, state) => {
      const request = active.current;
      if (request?.curl) {
        if (!isCurrent(request) || state.numberActiveTouches !== 1) {
          request.controller.abort();
          resolveCurlIntent(request.curl, "cancel");
          return;
        }
        const plan = current.current.props.plan;
        if (plan?.status !== "ready") { request.controller.abort(); resolveCurlIntent(request.curl, "cancel"); return; }
        const curl = request.curl;
        curl.progress = Math.max(0, Math.min(1, -state.dx * request.turn.direction / plan.viewport.width));
        if (viewportTop.current !== null) {
          curl.fingerY = Math.max(0, Math.min(1, (state.moveY - viewportTop.current) / plan.viewport.height));
        }
        curl.revision++;
        flushCurlDrag(request);
        return;
      }
      const d = drag.current;
      const s = current.current.surface;
      if (!d || s.status !== "paged" || active.current || state.numberActiveTouches !== 1 ||
          d.sourceKey !== s.plan.sourceKey || d.generation !== s.plan.generation ||
          pageInteractionBlocked(current.current.props.blockers)) {
        drag.current = null;
        resetTransform();
        return;
      }
      if (s.effectiveMode === "slide") {
        const direction = state.dx < 0 ? 1 : -1;
        const width = s.plan.viewport.width;
        x.setValue(makeReaderPageTurn(s, direction) ? Math.max(-width, Math.min(width, state.dx)) : 0);
      }
    },
    onPanResponderRelease: (_event, state) => {
      const request = active.current;
      if (request?.curl) {
        const plan = current.current.props.plan;
        const direction = plan?.status === "ready" ? readerPageSwipeDirection({
          dx: state.dx, dy: state.dy, vx: state.vx, elapsedMs: Date.now() - touchStart.current,
          touches: state.numberActiveTouches,
        }, plan.viewport.width, !isCurrent(request)) : null;
        resolveCurlIntent(request.curl, direction === request.turn.direction ? "commit" : "cancel");
        return;
      }
      const d = drag.current;
      drag.current = null;
      const s = current.current.surface;
      if (!d || s.status !== "paged" || active.current ||
          d.sourceKey !== s.plan.sourceKey || d.generation !== s.plan.generation) {
        resetTransform();
        return;
      }
      const direction = readerPageSwipeDirection({
        dx: state.dx, dy: state.dy, vx: state.vx, elapsedMs: Date.now() - touchStart.current,
        touches: state.numberActiveTouches,
      }, s.plan.viewport.width, pageInteractionBlocked(current.current.props.blockers));
      if (direction === null || !makeReaderPageTurn(s, direction)) {
        resetTransform();
        return;
      }
      void turnRef.current(direction);
    },
    onPanResponderTerminationRequest: () => true,
    onPanResponderTerminate: () => {
      if (active.current?.curl) resolveCurlIntent(active.current.curl, "cancel");
      drag.current = null;
      resetTransform();
    },
  }), [x]);

  const page = surface.status === "paged" ? surface.plan.pages[surface.pageIndex] : null;
  // Keep identical footer height for pending/ready/suspended modes; measuring
  // a smaller viewport only after readiness would create a layout feedback loop.
  const showPageBar = props.mode !== "scroll";
  const tailPadding = showPageBar && props.plan?.status === "ready" &&
    props.plan.sourceKey === props.activeSourceKey && props.plan.generation === props.activeGeneration
    ? props.plan.tailPadding : 0;
  const canPrevious = !busy && makeReaderPageTurn(surface, -1) !== null;
  const canNext = !busy && makeReaderPageTurn(surface, 1) !== null;
  return (
    <View style={styles.root}>
      <View ref={viewport} style={[styles.viewport, { backgroundColor: props.blankColor ?? tokens.bg }]} {...pan.panHandlers}>
        <Animated.View
          style={[styles.livePage, { transform: [{ translateX: x }] }]}
          pointerEvents={busy ? "none" : "auto"}
          importantForAccessibility={busy ? "no-hide-descendants" : "auto"}
        >
          {props.renderContent({ scrollEnabled: surface.status !== "paged" && !busy, tailPadding })}
          {page && page.blankHeight > 0 ? (
            <View
              accessible={false}
              importantForAccessibility="no-hide-descendants"
              style={[styles.pageBlank, { top: page.visibleHeight, backgroundColor: props.blankColor ?? tokens.bg }]}
            />
          ) : null}
        </Animated.View>
        {NovelNativeCurlSurface && (props.mode === "curl" || !!active.current?.curl) ? (
          <NovelNativeCurlSurface
            ref={nativeSurface}
            pointerEvents="none"
            importantForAccessibility="no-hide-descendants"
            style={styles.nativeCurlOverlay}
          />
        ) : null}
      </View>
      {showPageBar ? (
        <View style={[styles.pageBar, { backgroundColor: tokens.bgAccent, borderTopColor: tokens.separator }]}>
          <Pressable
            accessibilityRole="button" accessibilityLabel="上一页"
            accessibilityState={{ disabled: !canPrevious }}
            disabled={!canPrevious}
            onPress={() => void turnPage(-1)}
            style={({ pressed }) => [styles.pageButton, { opacity: !canPrevious ? 0.36 : pressed ? 0.68 : 1 }]}
          >
            <AppIcon name="back" size={17} color={tokens.textSoft} />
            <Text style={[styles.pageButtonText, { color: tokens.textSoft }]}>上一页</Text>
          </Pressable>
          <View style={styles.pageStatus}>
            <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[styles.label, { color: tokens.muted }]}>
              {surfaceLabel(surface)}
            </Text>
            {surface.status === "paged" && surface.curlUnavailable ? (
              <Text numberOfLines={1} style={[styles.unavailable, { color: tokens.textSoft }]}>
                拟真暂不可用 · {surface.effectiveMode === "instant" ? "无动画" : "滑动"}
              </Text>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button" accessibilityLabel="下一页"
            accessibilityState={{ disabled: !canNext }}
            disabled={!canNext}
            onPress={() => void turnPage(1)}
            style={({ pressed }) => [styles.pageButton, { opacity: !canNext ? 0.36 : pressed ? 0.68 : 1 }]}
          >
            <Text style={[styles.pageButtonText, { color: tokens.textSoft }]}>下一页</Text>
            <AppIcon name="chevronRight" size={17} color={tokens.textSoft} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  viewport: { flex: 1, minHeight: 0, overflow: "hidden" },
  livePage: { flex: 1, minHeight: 0 },
  nativeCurlOverlay: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  pageBlank: { position: "absolute", left: 0, right: 0, bottom: 0 },
  pageBar: {
    height: 48, flexDirection: "row", alignItems: "center", gap: space.xs,
    paddingHorizontal: space.sm, borderTopWidth: StyleSheet.hairlineWidth,
  },
  pageButton: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 4, borderRadius: radius.control },
  pageButtonText: { fontSize: font.label, fontWeight: "600" },
  pageStatus: { flex: 1, minWidth: 0, alignItems: "center" },
  label: { fontSize: font.label, lineHeight: 16, fontVariant: ["tabular-nums"] },
  unavailable: { fontSize: font.label, lineHeight: 16 },
});

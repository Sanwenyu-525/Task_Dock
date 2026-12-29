//! 浮岛透明高亮液态玻璃层（v31）：薄染色 + 锐利高光 + 桌面快照副本折射。
//!
//! 与原型不同，真实壳层每座岛屿是独立小窗口，Rust 返回的壁纸快照已按屏幕位置裁好；
//! 这里把快照放进胶囊内并用 SVG 圆角矩形位移贴图做边缘折射/色散，不再使用任何 blur。
//! 薄染色画在岛根背景（快照副本之下，不冲淡壁纸色彩）；无快照时只保留薄染色与高光，
//! 窗口透明直接透出真实桌面。

import { useMemo, type CSSProperties, type RefObject } from "react";
import {
  LIQUID_LENS_SPECS,
  createLiquidLensMapUrl,
  liquidLensScales,
  type LiquidLensKind,
} from "./liquidLens";
import { useElementSize } from "./useElementSize";
import { useShellAppearance } from "./useShellAppearance";

export interface IslandGlassProps {
  kind: LiquidLensKind;
  backdrop: string | null;
  pillRef: RefObject<HTMLElement | null>;
  /** 原始PNG像素 / 当前DPR；只用于居中Dock真实裁切，绝不拉伸到胶囊宽度。 */
  backdropSizeCss?: { width: number; height: number };
}

interface LensGeometry {
  width: number;
  height: number;
  mapUrl: string;
}

export function IslandGlass({ kind, backdrop, pillRef, backdropSizeCss }: IslandGlassProps) {
  const size = useElementSize(pillRef, [backdrop]);
  const spec = LIQUID_LENS_SPECS[kind];
  // 与 applyToRoot 写入 --ds-glass-radius 同源；设置实时变化时重算折射场。
  const { radius } = useShellAppearance();
  // 旧后端的未知几何 / 过量运行项仍可能超过可用采样宽，不能拉伸或重复纹理。
  const usableBackdrop = kind === "dock" && backdropSizeCss && size.w > backdropSizeCss.width + 1 ? null : backdrop;

  const lens = useMemo<LensGeometry | null>(() => {
    if (!usableBackdrop || size.w <= 0 || size.h <= 0) return null;
    const width = Math.max(24, Math.round(size.w));
    const height = Math.max(24, Math.round(size.h));
    const bezel = Math.min(spec.bezel, height / 2 - 1);
    const mapUrl = createLiquidLensMapUrl(width, height, bezel, radius);
    return mapUrl ? { width, height, mapUrl } : null;
  }, [usableBackdrop, size.w, size.h, spec.bezel, radius]);

  const scales = liquidLensScales(spec);
  const refractStyle: CSSProperties | undefined = lens
    ? { filter: `url(#${spec.id}) saturate(1.35) brightness(1.07) contrast(1.04)` }
    : undefined;

  return (
    <>
      {usableBackdrop ? (
        <span className="ds-island-refract" aria-hidden="true" style={refractStyle}>
          <i
            className={`ds-island-refract-bg ds-island-refract-bg--${kind}`}
            style={{
              backgroundImage: `url("${usableBackdrop}")`,
              ...(kind === "dock" && backdropSizeCss ? { width: `${backdropSizeCss.width}px`, height: `${backdropSizeCss.height}px`, top: "auto", bottom: 0 } : {}),
            }}
          />
        </span>
      ) : null}
      <span className="ds-liquid-sheen" aria-hidden="true" />
      {lens ? (
        <svg className="ds-lens-defs" width="0" height="0" aria-hidden="true" focusable="false">
          <defs>
            <filter
              id={spec.id}
              x={0}
              y={0}
              width={lens.width}
              height={lens.height}
              filterUnits="userSpaceOnUse"
              primitiveUnits="userSpaceOnUse"
              colorInterpolationFilters="sRGB"
            >
              <feImage
                href={lens.mapUrl}
                xlinkHref={lens.mapUrl}
                x={0}
                y={0}
                width={lens.width}
                height={lens.height}
                preserveAspectRatio="none"
                result="map"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="map"
                scale={scales.r}
                xChannelSelector="R"
                yChannelSelector="G"
                result="dR"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="map"
                scale={scales.g}
                xChannelSelector="R"
                yChannelSelector="G"
                result="dG"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="map"
                scale={scales.b}
                xChannelSelector="R"
                yChannelSelector="G"
                result="dB"
              />
              <feColorMatrix
                in="dR"
                type="matrix"
                values="1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1"
                result="cR"
              />
              <feColorMatrix
                in="dG"
                type="matrix"
                values="0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 0 1"
                result="cG"
              />
              <feColorMatrix
                in="dB"
                type="matrix"
                values="0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 0 1"
                result="cB"
              />
              <feComposite
                in="cR"
                in2="cG"
                operator="arithmetic"
                k1={0}
                k2={1}
                k3={1}
                k4={0}
                result="rg"
              />
              <feComposite
                in="rg"
                in2="cB"
                operator="arithmetic"
                k1={0}
                k2={1}
                k3={1}
                k4={0}
                result="rgb"
              />
              <feComposite in="rgb" in2="SourceGraphic" operator="in" result="out" />
            </filter>
          </defs>
        </svg>
      ) : null}
    </>
  );
}
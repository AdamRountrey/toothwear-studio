import type { UpperTipExample } from "./upperTipPreview";

export type WaferMotion = "shared" | "lower-carried";
export type WaferPoint = [number, number, number];

/** Endpoints in the hinge chart [radius, tangent arc at the reference radius, world Z].
 * Both endpoints already include the current lower-jaw rotation in arc units. */
export interface WaferKnot {
  closure: number;
  bottom: WaferPoint;
  top: WaferPoint;
  pressure: number;
  compression: number;
  upperSlipMm: number;
  lowerSlipMm: number;
}
export interface FoodWaferPreviewPatch {
  knots: WaferKnot[];
  tear: number;
  peakCompression: number;
}
export interface FoodWaferPreview {
  motion: WaferMotion;
  peakClosure: number;
  spacing: number;
  referenceRadius: number;
  origin: WaferPoint;
  initialOpening: number;
  pressureSlope: number;
  patches: FoodWaferPreviewPatch[];
  upperTips?: UpperTipExample[];
}
export type WaferPreviewFrame = Pick<FoodWaferPreview, "origin" | "initialOpening" | "referenceRadius">;
export function waferPointToWorld(frame: WaferPreviewFrame, v: WaferPoint): WaferPoint {
  const a = (v[1] - frame.initialOpening) / frame.referenceRadius;
  return [frame.origin[0] + v[0] * Math.cos(a), frame.origin[1] + v[0] * Math.sin(a), v[2]];
}
export interface FoodWaferPreviewSite {
  bottom: WaferPoint;
  top: WaferPoint;
  upperContact: WaferPoint | null;
  status: "carried" | "loaded" | "torn";
  pressure: number;
  upperSlipMm: number;
  lowerSlipMm: number;
}
function mix(a: number, b: number, f: number) {
  return a + (b - a) * f;
}

export function waferMixPoint(a: WaferPoint, b: WaferPoint, f: number): WaferPoint {
  return [mix(a[0], b[0], f), mix(a[1], b[1], f), mix(a[2], b[2], f)];
}
function at(p: FoodWaferPreviewPatch, c: number) {
  const knots = p.knots;
  let i = 1;
  while (i < knots.length && knots[i].closure < c) i++;
  if (i === knots.length) return knots[i - 1];
  const a = knots[i - 1], b = knots[i];
  const f = Math.max(0, (c - a.closure) / (b.closure - a.closure));
  return {
    closure: c,
    bottom: waferMixPoint(a.bottom, b.bottom, f),
    top: waferMixPoint(a.top, b.top, f),
    pressure: mix(a.pressure, b.pressure, f),
    compression: mix(a.compression, b.compression, f),
    upperSlipMm: mix(a.upperSlipMm, b.upperSlipMm, f),
    lowerSlipMm: mix(a.lowerSlipMm, b.lowerSlipMm, f),
  };
}

export function sampleFoodWaferPreview(
  preview: FoodWaferPreview,
  closure: number,
  phase: "closing" | "opening" = "closing",
): FoodWaferPreviewSite[] {
  const c = Math.max(0, Math.min(preview.peakClosure, closure));
  function world(v: WaferPoint): WaferPoint {
    return waferPointToWorld(preview, v);
  }
  return preview.patches.map(p => {
    const peak = at(p, preview.peakClosure);
    const torn = (phase === "closing" ? c : preview.peakClosure) >= p.tear;
    let q = at(p, torn ? p.tear : c);
    let pressure = q.pressure, u = q.upperSlipMm, l = q.lowerSlipMm;
    if (phase === "opening" && !torn) {
      const set = Math.max(0, 2 * (peak.compression - p.peakCompression));
      pressure = Math.max(0, (q.compression - set) * preview.pressureSlope);
      // Once contact unloads, the permanently compressed material follows
      // the lower again at its release position.
      if (q.compression <= set) {
        let release = p.knots[0].closure;
        for (let i = 1; i < p.knots.length; i++) {
          const a = p.knots[i - 1], b = p.knots[i];
          if (b.compression > set) {
            release = mix(a.closure, b.closure, (set - a.compression) / (b.compression - a.compression));
            break;
          }
        }
        const k = at(p, release), dc = c - release;
        q = {
          ...k,
          bottom: [k.bottom[0], k.bottom[1] + dc, k.bottom[2]],
          top: [k.top[0], k.top[1] + dc, k.top[2]],
        };
      }
      u = 2 * peak.upperSlipMm - q.upperSlipMm;
      l = 2 * peak.lowerSlipMm - q.lowerSlipMm;
    }
    const top = world(q.top);
    return {
      bottom: world(q.bottom),
      top,
      upperContact: pressure > 0 && !torn ? top : null,
      status: torn ? "torn" : pressure > 0 ? "loaded" : "carried",
      pressure: torn ? 0 : pressure,
      upperSlipMm: u,
      lowerSlipMm: l,
    };
  });
}

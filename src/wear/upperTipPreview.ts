import { Box3, Matrix4, Vector3 } from "three";
import type { WearGeometry } from "./engine";
import { makeCrownMatrices, type CrownRowLayout, type Vec3 } from "./crownRows";
import { createUpperSetupMatrix, type UpperSetupPose } from "./upperPose";
import { waferMixPoint, waferPointToWorld, type FoodWaferPreviewPatch, type WaferPreviewFrame } from "./waferPreview";

export interface UpperTipFrame {
  apex: Vec3;
  boundary: Float32Array;
  inverse: Matrix4;
  cap: Box3;
}

export interface UpperTipExample {
  apex: Vec3;
  boundary: Float32Array;
  loadedPaths: number;
  patchIndex: number | null;
  closure: number;
  pressure: number;
  slideInCap: number;
  distanceToApex: number | null;
}

/** Use the scan's original upper-crown height axis, prior to all crown and
 * row rotations. Slice the actual triangles to draw the 1 mm boundary. */
export function makeUpperTipFrames(source: WearGeometry, layout: CrownRowLayout, rotation: Vec3, pose: UpperSetupPose): UpperTipFrame[] {
  const p = source.positions, count = source.indices?.length ?? p.length / 3;
  const apex = new Vector3();
  let minY = Infinity;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i + 1] < minY) {
      minY = p[i + 1];
      apex.fromArray(p, i);
    }
  }
  const cut = minY + 1, cap = new Box3(), boundary: Vector3[] = [];
  const triangle = [new Vector3(), new Vector3(), new Vector3()];
  for (let i = 0; i < count; i += 3) {
    for (let k = 0; k < 3; k++) triangle[k].fromArray(p, 3 * (source.indices?.[i + k] ?? i + k));
    if (triangle.every(v => v.y > cut)) continue;
    const crossings: Vector3[] = [];
    for (let k = 0; k < 3; k++) {
      const a = triangle[k], b = triangle[(k + 1) % 3];
      if (a.y <= cut) cap.expandByPoint(a);
      if ((a.y <= cut) === (b.y <= cut)) continue;
      const hit = a.clone().lerp(b, (cut - a.y) / (b.y - a.y));
      crossings.push(hit);
      cap.expandByPoint(hit);
    }
    if (crossings.length === 2 && !crossings[0].equals(crossings[1])) boundary.push(...crossings);
  }
  if (cap.isEmpty() || !boundary.length) return [];
  const pivot = layout.min.map((v, i) => (v + layout.max[i]) / 2) as Vec3;
  const row = createUpperSetupMatrix(pose, pivot);
  return makeCrownMatrices(layout, rotation).map(m => {
    m.premultiply(row);
    const points = new Float32Array(boundary.length * 3);
    boundary.forEach((v, i) => v.clone().applyMatrix4(m).toArray(points, 3 * i));
    return { apex: apex.clone().applyMatrix4(m).toArray() as Vec3, boundary: points, inverse: m.clone().invert(), cap };
  });
}

/** Clip a contact segment to the original terminal slab and its local X/Z
 * bounds. The latter exclude unrelated crowns beyond this cap. */
function clipCap(a: Vector3, b: Vector3, box: Box3) {
  let lo = 0, hi = 1;
  for (const k of ["x", "y", "z"] as const) {
    const delta = b[k] - a[k], min = box.min[k] - 1e-6, max = box.max[k] + 1e-6;
    if (Math.abs(delta) < 1e-12) {
      if (a[k] < min || a[k] > max) return null;
    } else {
      const u = (min - a[k]) / delta, v = (max - a[k]) / delta;
      lo = Math.max(lo, Math.min(u, v));
      hi = Math.min(hi, Math.max(u, v));
      if (hi <= lo) return null;
    }
  }
  return [lo, hi] as const;
}

/** Scan all positively loaded closing routes before the display samples are
 * chosen. The upper interface retraces the surviving route on release.
 * The inspection interpolates each short facet segment in world space. */
export class UpperTipTraceAudit {
  readonly examples: UpperTipExample[];
  private readonly apexes: Vector3[];
  constructor(private readonly frames: UpperTipFrame[], private readonly hinge: WaferPreviewFrame, private readonly peak: number) {
    this.examples = frames.map(frame => ({ apex: frame.apex, boundary: frame.boundary,
      loadedPaths: 0, patchIndex: null, closure: 0, pressure: 0, slideInCap: 0, distanceToApex: null }));
    this.apexes = frames.map(f => new Vector3(...f.apex));
  }
  observe(index: number, patch: FoodWaferPreviewPatch) {
    const hit = new Uint8Array(this.frames.length), slip = new Float64Array(this.frames.length);
    const a = new Vector3(), b = new Vector3(), localA = new Vector3(), localB = new Vector3(), delta = new Vector3(), offset = new Vector3();
    for (let k = 1; k < patch.knots.length; k++) {
      const start = patch.knots[k - 1], end = patch.knots[k];
      if (start.closure >= this.peak || start.closure >= patch.tear) break;
      const reached = Math.min(end.closure, this.peak, patch.tear);
      const f = (reached - start.closure) / (end.closure - start.closure);
      const p0 = start.pressure, p1 = p0 + f * (end.pressure - p0);
      if (f <= 0 || Math.max(p0, p1) <= 0) continue;
      a.fromArray(waferPointToWorld(this.hinge, start.top));
      b.fromArray(waferPointToWorld(this.hinge, waferMixPoint(start.top, end.top, f)));
      delta.subVectors(b, a);
      const lengthSq = delta.lengthSq();
      for (let i = 0; i < this.frames.length; i++) {
        const frame = this.frames[i], result = this.examples[i];
        localA.copy(a).applyMatrix4(frame.inverse);
        localB.copy(b).applyMatrix4(frame.inverse);
        const clip = clipCap(localA, localB, frame.cap);
        if (clip) {
          hit[i] = 1;
          const [lo, hi] = clip, t = p1 > p0 ? hi : lo;
          const pressure = p0 + (p1 - p0) * t;
          slip[i] += (end.upperSlipMm - start.upperSlipMm) * f * (hi - lo);
          if (result.distanceToApex !== null || result.patchIndex === null || pressure > result.pressure) {
            result.patchIndex = index;
            result.pressure = pressure;
            result.closure = start.closure + (reached - start.closure) * t;
            result.distanceToApex = null;
          }
        } else if (!result.loadedPaths && !hit[i]) {
          const ideal = lengthSq ? offset.subVectors(this.apexes[i], a).dot(delta) / lengthSq : (p1 > p0 ? 1 : 0);
          // If the minimum is at first touch or tear, show the closest point
          // just inside the loaded interval so the upper marker is visible.
          const t = Math.min(p1 === 0 ? 1 - 1e-5 : 1, Math.max(p0 === 0 ? 1e-5 : 0, ideal));
          const distance = offset.copy(a).addScaledVector(delta, t).distanceTo(this.apexes[i]);
          if (result.distanceToApex === null || distance < result.distanceToApex) {
            result.patchIndex = index;
            result.closure = start.closure + (reached - start.closure) * t;
            result.pressure = p0 + (p1 - p0) * t;
            result.distanceToApex = distance;
          }
        }
      }
    }
    this.examples.forEach((row, i) => {
      if (hit[i]) row.loadedPaths++;
      if (row.patchIndex === index) row.slideInCap = slip[i];
    });
  }
}

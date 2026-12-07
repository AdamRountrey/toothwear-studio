import type { Interval, PrepareWearOptions, WearColumn, WearState } from "./engine";
import type { HingeWearState } from "./hingeClosure";
import { BiteContactTracker } from "./contactDiagnostics";
import type { UpperTipFrame } from "./upperTipPreview";
import { FoodWaferBite, validateFoodWafer, type FoodWaferPreview, type FoodWaferSettings } from "./foodWafer";

// Exploratory model units. A local normal indentation of 0.25 gives unit
// relative pressure, at which one unit of slip removes one unit of combined
// normal depth. No enamel stiffness, biological rate or bite force is implied.
export const SLIDING_PRESSURE_LENGTH = 0.25;
export const SLIDING_DEFLECTION_LIMIT = 0.5;
export const DEFAULT_HEAD_ON_RECESSION_FRACTION = 0.01;
export const DEFAULT_HEAD_ON_REFERENCE_PRESSURE = 100; // N per model unit squared
const FATIGUE_TANGENTIAL_LIMIT = 0.25;
// Work budget for explicit food-surface integration on one bite. Check the
// maximum loaded dose before the jaw moves, so an unsupported request leaves
// both tooth geometry and all per-bite histories available for a retry.
const MAX_WAFER_SUBSTEPS = 512;

export interface HeadOnWearSettings {
  /** Recession per released dose, as a fraction of elastic indentation at referencePressure. */
  recessionFraction: number;
  referencePressure?: number;
}

export interface SlidingContactSegment {
  cell: number;
  upperIndex: number;
  lowerIndex: number;
  phase: "closing" | "opening";
  startNormalIndentation: number;
  endNormalIndentation: number;
  loadedTravel: number;
  slidingDistance: number;
  normalTravel: number;
  /** Bit 1 for unresolved radial/X slope, bit 2 for transverse/Z. */
  unresolvedAxes: number;
}

type ContactObserver = (segment: SlidingContactSegment) => void;

export interface SlidingBiteOptions {
  foodWafer?: FoodWaferSettings;
  captureWaferPreview?:boolean;
  waferUpperTips?:UpperTipFrame[];
  headOnWear?: HeadOnWearSettings;
  trackContacts?: boolean;
  observeSegment?: ContactObserver;
}

export type SlidingForceStop = ({
  /** Scalar sum of normal contact forces on one jaw, in newtons. */
  targetForce: number;
  targetTorque?: never;
} | {
  /** One side's resisting moment about the hinge, in newton model units. */
  targetTorque: number;
  targetForce?: never;
}) & {
  /** Normal pressure per unit of normal indentation, N per model unit cubed. */
  contactStiffness: number;
};

export function validateHeadOnWear(settings: HeadOnWearSettings, force?: SlidingForceStop): void {
  if (!force) throw new Error("Head-on pressure wear requires a bite-force or hinge-torque target and contact stiffness.");
  if (!settings || !Number.isFinite(settings.recessionFraction) || settings.recessionFraction <= 0 || settings.recessionFraction > 1)
    throw new Error("Pressure recession per dose must be greater than zero and at most 100% of reference indentation.");
  const reference = settings.referencePressure ?? DEFAULT_HEAD_ON_REFERENCE_PRESSURE;
  if (!Number.isFinite(reference) || reference <= 0 || !Number.isFinite(reference / force.contactStiffness) ||
      reference / force.contactStiffness * settings.recessionFraction === 0)
    throw new Error("Use a finite positive reference pressure and representable reference depth for pressure wear.");
}

export function validateSlidingForceStop(stop: SlidingForceStop): void {
  if (!stop || (stop.targetForce === undefined) === (stop.targetTorque === undefined))
    throw new Error("Choose one bite-force or hinge-torque target.");
  const target = stop.targetTorque ?? stop.targetForce;
  if (!Number.isFinite(target) || target <= 0 ||
    !Number.isFinite(stop.contactStiffness) || stop.contactStiffness <= 0)
    throw new Error("Bite force or torque and contact stiffness must both be positive finite values.");
  const normalizedTarget = target / stop.contactStiffness;
  if (!Number.isFinite(normalizedTarget) || normalizedTarget === 0)
    throw new Error("The bite load and stiffness ratio exceeds numerical precision.");
}

export function validateSlidingWear(options: Pick<PrepareWearOptions, "slidingWear" | "contactSpread" | "chipThickness">) {
  if (options.slidingWear && ((options.contactSpread ?? 0) !== 0 || (options.chipThickness ?? 0) !== 0))
    throw new Error("Sliding tooth wear requires direct contact. Set Gaussian spread and thin-wall chipping to zero.");
}

function midpointOffset(column: WearColumn | undefined, upper: Interval, lower: Interval): number {
  if (!column) return NaN;
  const u = column.upper[column.upperStart], l = column.lower[column.lowerEnd];
  // Do not differentiate across a void or a jump to a disjoint solid layer.
  if (!u || !l || u.max <= upper.min || u.min >= upper.max
      || l.max <= lower.min || l.min >= lower.max) return NaN;
  return ((u.min - upper.min) + (l.max - lower.max)) / 2;
}

function slope(negative: number, positive: number, spacing: number): number {
  if (Number.isFinite(negative)) return Number.isFinite(positive) ? (positive - negative) / (2 * spacing) : -negative / spacing;
  return Number.isFinite(positive) ? positive / spacing : NaN;
}

type Row = "upper" | "lower";
type GridAxis = 0 | 1;
type CapSlope = { slope: number; source: string; changesWithWear: boolean };

/** Require adjacent, surviving material on the same exposed side of the row.
 * Neither an empty neighbor nor a jump through a gap to a new layer supplies a
 * derivative. This also applies to each link of a diagonal stencil. */
function supportingCap(column: WearColumn | undefined, row: Row, reference: Interval): Interval | undefined {
  if (!column) return undefined;
  const cap = row === "upper" ? column.upper[column.upperStart] : column.lower[column.lowerEnd];
  if (!cap || cap.min >= cap.max || cap.min >= reference.max || cap.max <= reference.min) return undefined;
  return cap;
}

/** Food recession increases upper.min or -lower.max. In either signed chart
 * h_t = speed * |grad h|: material can recede toward a neighboring higher h.
 * A larger slope measured on the downhill side must not deepen a local pit.
 * Each axis takes its strongest connected uphill difference (Godunov flux). */
function waferFaceSlope(state: WearState, upper: boolean, cell: number): number {
  const { grid, columns } = state, { nx, nz, spacing } = grid;
  const column = columns[cell], row = upper ? "upper" : "lower";
  const cap = column[row][upper ? column.upperStart : column.lowerEnd];
  const x = cell % nx, z = Math.floor(cell / nx);
  function uphill(minus: number, plus: number, axis: GridAxis) {
    const a = supportingCap(columns[minus], row, cap), b = supportingCap(columns[plus], row, cap);
    if (!a && !b) {
      // At an isolated face the scanned triangle supplies a measured slope.
      // An unsupported direction with no scan measurement gives no slip.
      const measured = (upper ? cap.initialMinSlope : cap.initialMaxSlope)?.[axis];
      return measured !== undefined && Number.isFinite(measured) ? Math.abs(measured) : 0;
    }
    const rise = (site: Interval | undefined) => !site ? 0 : upper ? site.min - cap.min : cap.max - site.max;
    return Math.max(0, rise(a), rise(b)) / spacing;
  }
  const gx = uphill(x > 0 ? cell-1 : -1, x+1 < nx ? cell+1 : -1, 0);
  const gz = uphill(z > 0 ? cell-nx : -1, z+1 < nz ? cell+nx : -1, 1);
  // The dose is lateral mm. Multiplying by slope in chart units gives cap
  // travel directly: physical slope and physical-to-chart conversion cancel
  // their common hinge factor r/R.
  return Math.hypot(gx,gz);
}

function faceSlope(state: WearState, cell: number, row: Row, cap: Interval, axis: GridAxis): CapSlope | undefined {
  const { nx, nz, spacing } = state.grid, x = cell % nx, z = Math.floor(cell / nx);
  const at = (a: number, b: number) => {
    const i = axis === 0 ? x + a : x + b, j = axis === 0 ? z + b : z + a;
    return i >= 0 && i < nx && j >= 0 && j < nz ? state.columns[j * nx + i] : undefined;
  };
  const offset = (neighbor: Interval | undefined) => !neighbor ? NaN : row === "upper" ? neighbor.min - cap.min : neighbor.max - cap.max;
  const direct = slope(offset(supportingCap(at(-1, 0), row, cap)), offset(supportingCap(at(1, 0), row, cap)), spacing);
  if (Number.isFinite(direct)) return { slope: direct, source: row + " grid", changesWithWear: true };

  // If the requested axis has no direct neighbor, estimate its component
  // from connected diagonals after subtracting the resolved orthogonal slope.
  const minus = supportingCap(at(0, -1), row, cap), plus = supportingCap(at(0, 1), row, cap);
  const orthogonal = slope(offset(minus), offset(plus), spacing);
  if (Number.isFinite(orthogonal)) {
    let total = 0, count = 0;
    for (const b of [-1, 1]) {
      const bridge = b < 0 ? minus : plus;
      if (!bridge) continue;
      for (const a of [-1, 1]) {
        const diagonal = supportingCap(at(a, b), row, bridge);
        if (!diagonal) continue;
        total += a * (offset(diagonal) / spacing - b * orthogonal);
        count++;
      }
    }
    if (count) return { slope: total / count, source: row + " diagonal", changesWithWear: true };
  }
  const original = (row === "upper" ? cap.initialMinSlope : cap.initialMaxSlope)?.[axis];
  return original !== undefined && Number.isFinite(original)
    ? { slope: original, source: row + " source triangle", changesWithWear: false } : undefined;
}

function axisSlope(state: WearState, cell: number, u: Interval, l: Interval, axis: GridAxis): CapSlope {
  const { nx, nz, spacing } = state.grid;
  const coord = axis === 0 ? cell % nx : Math.floor(cell / nx), stride = axis === 0 ? 1 : nx, count = axis === 0 ? nx : nz;
  const minus = coord > 0 ? midpointOffset(state.columns[cell - stride], u, l) : NaN;
  const plus = coord + 1 < count ? midpointOffset(state.columns[cell + stride], u, l) : NaN;
  const paired = slope(minus, plus, spacing);
  if (Number.isFinite(paired)) return { slope: paired, source: "paired grid", changesWithWear: false };

  // At the boundary of the contact footprint the two individual enamel
  // surfaces can extend in different directions. Reconstruct each supported
  // face there, then take their signed mean, as for the regular pair midpoint.
  const upper = faceSlope(state, cell, "upper", u, axis), lower = faceSlope(state, cell, "lower", l, axis);
  if (upper && lower) return { slope: (upper.slope + lower.slope) / 2, source: upper.source + " + " + lower.source,
    changesWithWear: upper.changesWithWear || lower.changesWithWear };
  return upper ?? lower ?? { slope: 0, source: "unresolved", changesWithWear: false };
}

/** Slopes in stored solver travel per unit of grid spacing. In a hinged grid,
 * X denotes the radial direction. Multiply each slope by r/R for physical
 * incidence. An unresolved direction contributes zero inferred sliding. */
export function inspectSlidingContactOrientation(state: WearState, cell: number) {
  const column = state.columns[cell];
  if (!column) return undefined;
  const u = column.upper[column.upperStart], l = column.lower[column.lowerEnd];
  if (!u || !l) return undefined;
  return { x: axisSlope(state, cell, u, l, 0), z: axisSlope(state, cell, u, l, 1) };
}

/** With normal and slip direction held over the step, indentation d in solver
 * travel obeys d' = 1 - rate*d. Normal pressure is d*metric*cos/pressureLength,
 * physical slip is metric*sin per unit travel, and normal wear depth maps back
 * to a cap height by dividing by metric*cos. Thus rate = metric*sin/pressureLength.
 * Only the part of the step after first touch enters this equation. */
function permanentRecession(duration: number, indentation: number, rate: number): number {
  if (duration <= 0 || rate === 0) return 0;
  const approach = -Math.expm1(-rate * duration) / rate;
  return Math.max(0, duration - approach + indentation * rate * approach);
}

/** On opening, indentation decays as d' = -1 - rate*d. Once the cap
 * separates there is neither pressure nor additional sliding abrasion. */
function openingRecession(duration: number, indentation: number, rate: number): number {
  if (rate === 0 || duration <= 0 || indentation <= 0) return 0;
  const contactTravel = Math.log1p(rate * indentation) / rate;
  if (duration >= contactTravel) return Math.max(0, indentation - contactTravel);
  return Math.max(0, (1 + rate * indentation) * (-Math.expm1(-rate * duration) / rate) - duration);
}

function travelToDeflection(initial: number, limit: number, rate: number): number {
  if (rate === 0) return Math.max(0, limit - initial);
  // The steady-state deflection is 1/rate. A load already at the limit can
  // continue if abrasion relieves it at least as fast as the jaw approaches.
  if (limit * rate >= 1 && initial <= limit) return Infinity;
  if (initial >= limit) return 0;
  return -Math.log1p(-rate * (limit - initial) / (1 - rate * initial)) / rate;
}

function travelToWearThrough(initial: number, rate: number, duration: number, capacity: number,
  recession = permanentRecession): number {
  if (recession(duration, initial, rate) < capacity) return Infinity;
  let lo = 0, hi = duration;
  for (let i = 0; i < 48; i++) {
    const middle = (lo + hi) / 2;
    if (recession(middle, initial, rate) < capacity) lo = middle;
    else hi = middle;
  }
  return hi;
}

/** Only the incubation of the currently exposed solid interval at a cell
 * survives. A new opponent can load that same interval on a later bite. */
interface FatigueSurface {
  cell: number;
  layer: number;
  remainingIncubation?: number;
  bite: number;
  dose: number;
  normalTravel: number;
}

interface SurfaceFatigue {
  upper: Map<number, FatigueSurface>;
  lower: Map<number, FatigueSurface>;
  active: FatigueSurface[];
  bite: number;
}

interface SlidingWorkspace {
  rate: Float64Array;
  normalTravel: Float64Array;
  initialTouch: Float64Array;
  cellsByFirstTouch: number[];
  cachedSlope: Uint8Array;
  unresolvedAxes: Uint8Array;
  tracker?: BiteContactTracker;
  fatigue?: SurfaceFatigue;
  headOnUpperVolume: number;
  headOnLowerVolume: number;
  active: number[];
  materialChanges: number;
}
const workspaces = new WeakMap<WearState, SlidingWorkspace>();

function workspaceFor(state: WearState): SlidingWorkspace {
  let w = workspaces.get(state);
  if (!w) {
    const n = state.columns.length, initialTouch = new Float64Array(n), cellsByFirstTouch: number[] = [];
    for (let cell = 0; cell < n; cell++) {
      const c = state.columns[cell], u = c.upper[0], l = c.lower.at(-1);
      if (!u || !l) continue;
      initialTouch[cell] = u.initialMin - l.initialMax;
      cellsByFirstTouch.push(cell);
    }
    // Wear can only increase the gap. A path that could not reach the jaw
    // before this pose in the unworn assembly can be skipped on every cycle.
    cellsByFirstTouch.sort((a, b) => initialTouch[a] - initialTouch[b]);
    w = { rate: new Float64Array(n), normalTravel: new Float64Array(n),
      initialTouch, cellsByFirstTouch, cachedSlope: new Uint8Array(n), unresolvedAxes: new Uint8Array(n),
      active: [], materialChanges: 0, headOnUpperVolume: 0, headOnLowerVolume: 0 };
    workspaces.set(state, w);
  }
  return w;
}

export function getBiteContactTracker(state: WearState): BiteContactTracker | undefined {
  return workspaces.get(state)?.tracker;
}

/** Scalar sum on one jaw. A spring's normal indentation is d*(r/R)*cos(a)
 * and its contact area is projected cell area / cos(a). Their product is
 * d*volumePerTravel, with r/R = 1 on a Cartesian grid. Thus stiffness times
 * this compression volume gives force without dividing by grazing cosines. */
export function slidingContactForce(state: WearState, contactStiffness: number): number {
  return contactReactionAtPose(state, contactStiffness).reversalForce;
}

interface SlidingReaction {
  reversalForce: number;
  reversalTorque?: number;
}

function hingeReferenceRadius(state: WearState): number | undefined {
  return (state as Partial<HingeWearState>).hinge?.referenceRadius;
}

function contactReactionAtPose(state: WearState, contactStiffness: number, radius?: number, upperShare?: number): SlidingReaction {
  if (!Number.isFinite(contactStiffness) || contactStiffness <= 0)
    throw new Error("Contact stiffness must be positive and finite.");
  const w = workspaceFor(state), area = state.grid.spacing ** 2;
  let compressionVolume = 0, moment = 0;
  for (const cell of w.cellsByFirstTouch) {
    if (w.initialTouch[cell] >= state.closure) break;
    const c = state.columns[cell], u = c.upper[c.upperStart], l = c.lower[c.lowerEnd];
    if (!u || !l) continue;
    const depth = state.closure - (u.min - l.max);
    if (depth <= 0) continue;
    const volume = c.volumePerTravel ?? area;
    compressionVolume += volume * depth;
    if (radius !== undefined) {
      measureContact(state, w, cell, u, l, volume / area, upperShare === .5);
      moment += volume * depth * (radius * w.normalTravel[cell]);
    }
  }
  return { reversalForce: contactStiffness * compressionVolume,
    ...(radius !== undefined && { reversalTorque: contactStiffness * moment }) };
}

/** Find the first force or torque crossing before advancing material. A load can fall
 * if a previously indented patch acquires a steeper sliding direction. On
 * each interval with frozen slopes, every individual spring is monotone:
 * d' = 1-rate*d after engagement. Summing their separate maxima bounds also
 * the unsampled interior, including contacts that engage midway through. */
function firstLoadCrossing(state: WearState, w: SlidingWorkspace, start: number, end: number, stop: SlidingForceStop, radius?: number,
  wafer?: FoodWaferBite) {
  const torqueRadius = stop.targetTorque !== undefined ? radius : undefined;
  const target = (stop.targetTorque ?? stop.targetForce) / stop.contactStiffness, area = state.grid.spacing ** 2;
  function sample(pose: number, left: number, bound: boolean) {
    let total = 0, maximum = 0, derivative = 0, minimumDerivative = 0;
    for (const cell of w.active) {
      const c = state.columns[cell], touch = c.upper[c.upperStart].min - c.lower[c.lowerEnd].max;
      if (pose <= touch) continue;
      // Virtual work: normal motion per radian is R * normalTravel = r*cos(a).
      // Only the circumferential component of the contact normal resists closure.
      const weight = (c.volumePerTravel ?? area) * (torqueRadius === undefined ? 1 : torqueRadius * w.normalTravel[cell]);
      const rate = w.rate[cell];
      const initial = Math.max(0, start - touch), engaged = Math.max(start, touch);
      const initialDerivative = 1 - rate * initial;
      const duration = pose - engaged;
      const approach = rate > 0 ? -Math.expm1(-rate * duration) / rate : duration;
      const indentation = initial + initialDerivative * approach;
      total += weight * indentation;
      const slope = weight * (1 - rate * indentation);
      derivative += slope;
      if (bound && initialDerivative < 0) {
        // Falling patches are already engaged at the start of the segment.
        const leftDepth = initial + initialDerivative * (-Math.expm1(-rate * (left - start)) / rate);
        maximum += weight * leftDepth;
        minimumDerivative += weight * (1 - rate * leftDepth);
      } else {
        maximum += weight * indentation;
        if (touch <= left) minimumDerivative += slope;
      }
    }
    if (wafer) {
      const food = wafer.moment.sample(pose,left,bound);
      total += food.total / stop.contactStiffness;
      maximum += food.maximum / stop.contactStiffness;
      derivative += food.derivative / stop.contactStiffness;
      minimumDerivative += food.minimumDerivative / stop.contactStiffness;
    }
    return { total, maximum, derivative, minimumDerivative };
  }
  type Crossing = { closure: number; load: number };
  const hit = (closure: number, total: number): Crossing => ({ closure, load: stop.contactStiffness * total });
  function search(left: number, right: number): Crossing | undefined {
    const b = sample(right, left, true);
    if (b.maximum < target) return;
    let lo = left, hi = right;
    let top = b;
    const a = sample(left, left, false);
    if (a.total >= target) return hit(left, a.total);
    if (b.minimumDerivative < 0) {
      // Visit earlier poses first, even when the right endpoint is loaded
      // beyond the target. It could already have crossed and dipped below.
      const mid = lo + (hi - lo) / 2;
      if (mid > lo && mid < hi && hi - lo > 1e-11 * Math.max(1, Math.abs(hi)))
        return search(lo, mid) ?? search(mid, hi);
      // A food link's yield peak can touch the target at a single, non-dyadic
      // pose. Endpoints arbitrarily close on both sides can remain below it.
      if (wafer && b.total < target) {
        const peak = wafer.moment.firstKnotAtTarget(left, right, target, pose => sample(pose,pose,false).total);
        if (peak) return hit(peak.closure, peak.total);
      }
      return b.total >= target ? hit(right, b.total) : undefined;
    }
    // The sum of the minimum spring derivatives certifies a nondecreasing
    // total. More springs can engage within the interval, so bracket Newton.
    if (b.total < target) return;
    while (top.total - target > 1e-11 * target) {
      let pose = hi - (top.total - target) / top.derivative;
      if (!(pose > lo && pose < hi)) pose = lo + (hi - lo) / 2;
      if (pose === lo || pose === hi) break;
      const at = sample(pose, pose, false);
      if (at.total >= target) { hi = pose; top = at; }
      else {
        lo = pose;
        if (target - at.total <= 1e-12 * target) return hit(pose, at.total);
      }
    }
    return hit(hi, top.total);
  }
  return search(start, end);
}

function measureContact(state: WearState, w: SlidingWorkspace, cell: number, u: Interval, l: Interval,
  metric: number, equalShare: boolean) {
  if (equalShare && w.cachedSlope[cell]) return false;
  const x = axisSlope(state, cell, u, l, 0), z = axisSlope(state, cell, u, l, 1);
  // In polar coordinates the physical gradients are r*dθ/dr and r*dθ/dz;
  // the cap heights are R*θ. The Cartesian path has metric = 1.
  const tangentSlope = metric * Math.hypot(x.slope, z.slope);
  const cosine = 1 / Math.hypot(1, tangentSlope);
  w.unresolvedAxes[cell] = (x.source === "unresolved" ? 1 : 0) | (z.source === "unresolved" ? 2 : 0);
  w.normalTravel[cell] = metric * cosine;
  w.rate[cell] = (metric * tangentSlope * cosine) / SLIDING_PRESSURE_LENGTH;
  const changesWithWear = !equalShare || x.changesWithWear || z.changesWithWear;
  w.cachedSlope[cell] = changesWithWear ? 0 : 1;
  return changesWithWear;
}

function wearCapacity(u: Interval, l: Interval, upperShare: number) {
  return Math.min(upperShare > 0 ? (u.max - u.min) / upperShare : Infinity,
    upperShare < 1 ? (l.max - l.min) / (1 - upperShare) : Infinity);
}

/** Within an increment the slope is fixed and indentation is monotone. The
 * endpoints therefore give the peak pressure. Clip the return stroke at the
 * instant of separation before accumulating physical slip or path length. */
function recordContactSegment(observe: ContactObserver, phase: SlidingContactSegment["phase"],
  column: WearColumn, w: SlidingWorkspace, cell: number, cellArea: number,
  initial: number, travel: number, wear: number) {
  if (travel <= 0) return;
  const rate = w.rate[cell], normalTravel = w.normalTravel[cell];
  const loaded = phase === "closing" ? travel : Math.min(travel,
    rate === 0 ? initial : Math.log1p(rate * initial) / rate);
  if (loaded <= 0) return;
  const final = Math.max(0, initial + (phase === "closing" ? loaded : -loaded) - wear);
  observe({
    cell, upperIndex: column.upperStart, lowerIndex: column.lowerEnd, phase,
    startNormalIndentation: initial * normalTravel, endNormalIndentation: final * normalTravel,
    loadedTravel: loaded * ((column.volumePerTravel ?? cellArea) / cellArea),
    slidingDistance: loaded * rate * SLIDING_PRESSURE_LENGTH,
    normalTravel, unresolvedAxes: w.unresolvedAxes[cell],
  });
}

/** Both directions recede the same relaxed material caps. Return true at a
 * layer transition, when the active pair and adjacent slopes must be rebuilt. */
function removeMaterial(state: WearState, w: SlidingWorkspace, cell: number, wear: number, upperShare: number) {
  if (wear <= 0) return false;
  const c = state.columns[cell], u = c.upper[c.upperStart], l = c.lower[c.lowerEnd];
  const volume = c.volumePerTravel ?? state.grid.spacing ** 2;
  let layerChanged = false;
  if (upperShare > 0) {
    let min = Math.min(u.max, u.min + wear * upperShare);
    if (u.max - min <= state.epsilon) min = u.max;
    if (min > u.min) {
      c.upper[c.upperStart] = { ...u, min };
      state.removedUpperVolume += (min - u.min) * volume;
      w.materialChanges++;
      if (min === u.max) { c.upperStart++; layerChanged = true; }
    }
  }
  if (upperShare < 1) {
    let max = Math.max(l.min, l.max - wear * (1 - upperShare));
    if (max - l.min <= state.epsilon) max = l.min;
    if (max < l.max) {
      c.lower[c.lowerEnd] = { ...l, max };
      state.removedLowerVolume += (l.max - max) * volume;
      w.materialChanges++;
      if (max === l.min) { c.lowerEnd--; layerChanged = true; }
    }
  }
  return layerChanged;
}

/** Peak stress contributes one dose per actual load cycle. Each remaining
 * surface uses its strongest exposure if the opposing layer changed during
 * that cycle. There is no time integral, pressure rank or absolute-slip gate. */
function applyPressureFatigue(state: WearState, scratch: SlidingWorkspace, tracker: BiteContactTracker,
  settings: HeadOnWearSettings, stiffness: number, upperShare: number): boolean {
  const history: SurfaceFatigue = scratch.fatigue ??= { upper: new Map(), lower: new Map(), active: [], bite: 0 };
  const reference = settings.referencePressure ?? DEFAULT_HEAD_ON_REFERENCE_PRESSURE;
  const depthPerDose = settings.recessionFraction * (reference / stiffness);
  history.bite++;
  let incubating = false;
  for (const row of ["upper", "lower"] as const) {
    const upper = row === "upper", share = upper ? upperShare : 1 - upperShare;
    history.active.length = 0;
    for (const p of tracker.loadedPairs) {
      if (p.unresolved || p.slip >= FATIGUE_TANGENTIAL_LIMIT * p.loadedTravel) continue;
      const c = state.columns[p.cell], layer = upper ? p.upperIndex : p.lowerIndex;
      if (layer !== (upper ? c.upperStart : c.lowerEnd)) continue;
      const directionalWeight = 1 - (p.slip / p.loadedTravel / FATIGUE_TANGENTIAL_LIMIT) ** 2;
      const dose = directionalWeight * (p.pressure / reference) ** 2;
      if (!(dose > 0)) continue;
      let surface = history[row].get(p.cell);
      if (!surface || surface.layer !== layer) {
        surface = { cell: p.cell, layer, bite: 0, dose: 0, normalTravel: 0 };
        history[row].set(p.cell, surface);
      }
      if (surface.bite !== history.bite) {
        surface.bite = history.bite;
        surface.dose = 0;
        history.active.push(surface);
      }
      if (dose > surface.dose) { surface.dose = dose; surface.normalTravel = p.normalTravel; }
    }
    for (const surface of history.active) {
      const remaining = surface.remainingIncubation;
      // The first effective load can fill incubation, but a distinct reload is
      // required for permanent loss. Intervening unloaded cycles add zero dose.
      surface.remainingIncubation = Math.max(0, (remaining ?? 1) - surface.dose);
      if (share === 0) continue;
      if (remaining === undefined || surface.dose <= remaining) {
        incubating ||= remaining === undefined || surface.remainingIncubation < remaining;
        continue;
      }
      const c = state.columns[surface.cell], cap = c[row][surface.layer];
      const wear = Math.min(cap.max - cap.min, share * depthPerDose * (surface.dose - remaining) / surface.normalTravel);
      removeMaterial(state, scratch, surface.cell, wear, upper ? 1 : 0);
      const after = c[row][surface.layer];
      const travel = upper ? after.min - cap.min : cap.max - after.max;
      if (travel === 0) continue;
      const display = tracker.trackedSurface(row, surface.cell, surface.layer);
      if (display) display.pressureWear = travel * surface.normalTravel;
      // Independent row histories can move the midpoint even with a 50:50
      // share. Every contact stencil supported by this cell must resample it.
      const { nx, nz } = state.grid, x = surface.cell % nx, z = Math.floor(surface.cell / nx);
      for (let j = Math.max(0, z - 1); j <= Math.min(nz - 1, z + 1); j++)
        scratch.cachedSlope.fill(0, j * nx + Math.max(0, x - 1), j * nx + Math.min(nx, x + 2));
    }
  }
  return incubating;
}

function validateSlidingStroke(state: WearState, target: number, upperShare: number, forceStop?: SlidingForceStop) {
  if (!Number.isFinite(target) || target < state.closure || !Number.isFinite(upperShare) || upperShare < 0 || upperShare > 1)
    throw new Error("Use a finite nondecreasing closure and a wear share between zero and one.");
  validateSlidingWear(state);
  if (forceStop !== undefined) validateSlidingForceStop(forceStop);
  if (forceStop?.targetTorque !== undefined) {
    const radius = hingeReferenceRadius(state);
    if (radius === undefined || !Number.isFinite(radius) || radius <= 0)
      throw new Error("A hinge torque limit requires a prepared hinged jaw.");
  }
  if (state.patches) throw new Error("Sliding tooth wear requires an unpartitioned direct-contact grid.");
}

/** One common jaw pose and independent elastic contact springs. Permanently
 * worn intervals stay in their relaxed shape, even when the current jaw pose
 * still loads them. The display can recover their compressed shape below. */
export function advanceSlidingWear(state: WearState, target: number, upperShare: number, forceStop?: SlidingForceStop): number | undefined {
  validateSlidingStroke(state, target, upperShare, forceStop);
  return closeSlidingJaw(state, target, upperShare, forceStop)?.reversalForce;
}

function closeSlidingJaw(state: WearState, target: number, upperShare: number, forceStop?: SlidingForceStop,
  observe?: ContactObserver, wafer?: FoodWaferBite): SlidingReaction | undefined {
  const radius = hingeReferenceRadius(state), isTorque = forceStop?.targetTorque !== undefined;
  if (state.slidingLoadLimited || target === state.closure)
    return forceStop && contactReactionAtPose(state, forceStop.contactStiffness, radius, upperShare);
  const { columns, grid } = state, cellArea = grid.spacing ** 2;
  const scratch = workspaceFor(state);
  const { rate, normalTravel, active } = scratch;
  if (upperShare !== 0.5) scratch.cachedSlope.fill(0);
  // Equal sharing leaves the pair midpoint invariant until a layer is worn
  // through. Asymmetric wear can change its slope; refresh on short steps.
  const step = upperShare === 0.5 ? Infinity : Math.min(grid.spacing / 2, SLIDING_PRESSURE_LENGTH);
  while (state.closure < target) {
    const start = state.closure;
    let firstLiveContact = Infinity;
    for (const cell of scratch.cellsByFirstTouch) {
      if (scratch.initialTouch[cell] >= firstLiveContact) break;
      const column = columns[cell];
      const u = column.upper[column.upperStart], l = column.lower[column.lowerEnd];
      if (u && l) firstLiveContact = Math.min(firstLiveContact, u.min - l.max);
    }
    if (!wafer && firstLiveContact === Infinity) {
      if (forceStop) { state.closure = target; state.slidingMaxDeflection = 0; }
      break;
    }
    if (!wafer && firstLiveContact > start) {
      state.closure = Math.min(target, firstLiveContact);
      state.slidingMaxDeflection = 0;
      continue;
    }
    const requested = Math.min(target, start + step);
    let next = requested, loadStop = Infinity, limitedCell = -1;
    let limitReason: WearState["slidingLimitReason"];
    active.length = 0;
    for (const cell of scratch.cellsByFirstTouch) {
      if (scratch.initialTouch[cell] >= next) break;
      const column = columns[cell], u = column.upper[column.upperStart], l = column.lower[column.lowerEnd];
      if (!u || !l) continue;
      const touch = u.min - l.max, engagedStart = Math.max(start, touch);
      if (engagedStart >= requested) continue;
      const metric = (column.volumePerTravel ?? cellArea) / cellArea;
      if (measureContact(state, scratch, cell, u, l, metric, upperShare === 0.5)) {
        // Single-face grid slopes can evolve even with equal wear on the pair.
        // Integrate the loaded portion in short steps before sampling it again.
        next = Math.min(next, engagedStart + Math.min(grid.spacing / 2, SLIDING_PRESSURE_LENGTH));
      }
      active.push(cell);
      const indentation = Math.max(0, start - touch);
      const pressureStop = forceStop ? Infinity :
        engagedStart + travelToDeflection(indentation, SLIDING_DEFLECTION_LIMIT / normalTravel[cell], rate[cell]);
      // Even at small normal indentation, an almost tangential column may
      // exhaust the combined thickness of both solids. Crossing another
      // material layer through a compressed cap is outside this contact model.
      const supportStop = u.max - l.min;
      const localStop = Math.min(pressureStop, supportStop);
      if (localStop < loadStop) {
        loadStop = localStop; limitedCell = cell;
        limitReason = pressureStop <= supportStop ? "deflection" : "layer";
      }
      next = Math.min(next, localStop);
      const capacity = wearCapacity(u, l, upperShare);
      if (next > engagedStart) {
        const layerDuration = travelToWearThrough(indentation, rate[cell], next - engagedStart, capacity);
        next = Math.min(next, engagedStart + layerDuration);
      }
    }
    next = Math.max(start, next);
    const hit = forceStop && firstLoadCrossing(state, scratch, start, next, forceStop, radius, wafer);
    if (hit) next = hit.closure;
    let maxDeflection = 0, consumedLayer = false, otherReaction = 0;
    for (const cell of active) {
      const column = columns[cell], u = column.upper[column.upperStart], l = column.lower[column.lowerEnd];
      const touch = u.min - l.max, duration = next - Math.max(start, touch);
      const initial = Math.max(0, start - touch);
      const wear = permanentRecession(duration, initial, rate[cell]);
      // Measure the companion reaction at the same instant, before an exhausted
      // layer can unload this contact. The crossing search already measured the target.
      if (hit && radius !== undefined && next > touch) {
        const approach = rate[cell] > 0 ? -Math.expm1(-rate[cell] * duration) / rate[cell] : duration;
        const depth = initial + (1 - rate[cell] * initial) * approach;
        otherReaction += depth * (column.volumePerTravel ?? cellArea) * (isTorque ? 1 : radius * normalTravel[cell]);
      }
      if (observe) recordContactSegment(observe, "closing", column, scratch, cell, cellArea, initial, duration, wear);
      if (removeMaterial(state, scratch, cell, wear, upperShare)) consumedLayer = true;
      const upper = column.upper[column.upperStart], lower = column.lower[column.lowerEnd];
      if (upper && lower) maxDeflection = Math.max(maxDeflection, (next - upper.min + lower.max) * normalTravel[cell]);
    }
    state.closure = next;
    state.slidingMaxDeflection = maxDeflection;
    if (consumedLayer) scratch.cachedSlope.fill(0);
    if (hit && forceStop) {
      state.slidingLoadLimited = true;
      state.slidingLimitReason = isTorque ? "torque" : "force";
      state.slidingLimitCell = undefined;
      const companion = forceStop.contactStiffness * otherReaction;
      return { reversalForce: isTorque ? companion : hit.load,
        ...(radius !== undefined && { reversalTorque: isTorque ? hit.load : companion }) };
    }
    if (next >= loadStop && !consumedLayer) {
      state.slidingLoadLimited = true;
      state.slidingLimitReason = limitReason;
      state.slidingLimitCell = limitedCell;
      break;
    }
    if (next === start && !consumedLayer) throw new Error("Sliding-wear increment is below the representable closure precision.");
  }
  if (!forceStop) return undefined;
  const reaction = contactReactionAtPose(state, forceStop.contactStiffness, radius, upperShare);
  if (wafer && reaction.reversalTorque !== undefined) reaction.reversalTorque += wafer.moment.sample(state.closure,state.closure,false).total;
  return reaction;
}

/** The teeth retrace their rigid-body paths. Any remaining indentation keeps
 * a contact loaded until the elastic approach and sliding recession relieve it.
 * No closed-pose seating is repeated and no lost material is restored. */
function reopenSlidingJaw(state: WearState, upperShare: number, scratch: SlidingWorkspace, observe?: ContactObserver) {
  const { grid } = state, cellArea = grid.spacing ** 2;
  const maxStep = upperShare === 0.5 ? Infinity : Math.min(grid.spacing / 2, SLIDING_PRESSURE_LENGTH);
  while (state.closure > 0) {
    const start = state.closure;
    let travel = Math.min(start, maxStep);
    scratch.active.length = 0;
    for (const cell of scratch.cellsByFirstTouch) {
      if (scratch.initialTouch[cell] >= start) break;
      const c = state.columns[cell], u = c.upper[c.upperStart], l = c.lower[c.lowerEnd];
      if (!u || !l) continue;
      const indentation = start - (u.min - l.max);
      if (indentation <= 0) continue;
      const metric = (c.volumePerTravel ?? cellArea) / cellArea;
      if (measureContact(state, scratch, cell, u, l, metric, upperShare === 0.5))
        travel = Math.min(travel, Math.min(grid.spacing / 2, SLIDING_PRESSURE_LENGTH));
      scratch.active.push(cell);
      const layerTravel = travelToWearThrough(indentation, scratch.rate[cell], travel,
        wearCapacity(u, l, upperShare), openingRecession);
      travel = Math.min(travel, layerTravel);
    }
    if (!scratch.active.length) break; // The rest of the opening stroke is unloaded.
    let consumedLayer = false;
    for (const cell of scratch.active) {
      const c = state.columns[cell], u = c.upper[c.upperStart], l = c.lower[c.lowerEnd];
      const initial = start - (u.min - l.max);
      const wear = openingRecession(travel, initial, scratch.rate[cell]);
      if (observe) recordContactSegment(observe, "opening", c, scratch, cell, cellArea, initial, travel, wear);
      if (removeMaterial(state, scratch, cell, wear, upperShare)) consumedLayer = true;
    }
    state.closure = start - travel;
    if (consumedLayer) scratch.cachedSlope.fill(0);
    if (state.closure === start && !consumedLayer) throw new Error("Sliding-wear opening is below the representable closure precision.");
  }
  state.closure = 0;
  state.slidingMaxDeflection = 0;
  state.slidingLoadLimited = false;
  state.slidingLimitCell = undefined;
  state.slidingLimitReason = undefined;
}

export interface SlidingBiteResult {
  peakClosure: number;
  peakDeflection: number;
  /** Whole-row normal force at reversal, before unloading, in newtons. */
  reversalForce?: number;
  /** One-sided resisting moment about the hinge at reversal, in N × model units. */
  reversalTorque?: number;
  contactLimited: boolean;
  limitReason?: WearState["slidingLimitReason"];
  limitCell?: number;
  closingUpperVolume: number;
  closingLowerVolume: number;
  openingUpperVolume: number;
  openingLowerVolume: number;
  /** Additional recession booked after unloading, distinct from sliding loss. */
  headOnWear?: HeadOnWearSettings;
  headOnUpperVolume?: number;
  headOnLowerVolume?: number;
  cumulativeHeadOnUpperVolume?: number;
  cumulativeHeadOnLowerVolume?: number;
  foodWafer?: FoodWaferSettings;
  /** Part of the combined hinge moment carried by food (N × model units). */
  waferReversalTorque?: number;
  waferPreview?:FoodWaferPreview;
  waferUpperVolume?: number;
  waferLowerVolume?: number;
  cumulativeWaferUpperVolume?: number;
  cumulativeWaferLowerVolume?: number;
  /** No resolvable recession or progress through pressure-wear incubation. */
  stalled: boolean;
}

/** Run one complete close–open stroke from the prepared opening. Closure is
 * a ceiling on each stroke: a loaded contact can reverse the jaw earlier.
 * Call repeatedly on the same state to accumulate permanent wear. */
export function advanceSlidingBite(state: WearState, targetClosure: number, upperShare: number, forceStop?: SlidingForceStop,
  options?: SlidingBiteOptions): SlidingBiteResult {
  if (!state.slidingWear || state.closure !== 0) throw new Error("Start repeated sliding bites from the prepared open pose with sliding wear enabled.");
  if (!Number.isFinite(targetClosure) || targetClosure <= 0) throw new Error("Sliding bites need a positive finite closure target.");
  validateSlidingStroke(state, targetClosure, upperShare, forceStop);
  const headOnWear = options?.headOnWear;
  if (options?.foodWafer !== undefined) {
    const food = options.foodWafer;
    validateFoodWafer(food);
    if (forceStop?.targetTorque === undefined) throw new Error("A food wafer requires repeated hinge bites with a one-sided torque limit.");
    const { originX, spacing, nx } = state.grid;
    const outerMetric = (originX + (nx-.5)*spacing) / hingeReferenceRadius(state)!;
    const loaded = Math.min(targetClosure*outerMetric,food.thickness/2);
    const pressure = 2*food.yieldPressure/food.thickness*loaded;
    const maxDose = food.abrasionCoefficient*pressure*(food.motion==="lower-carried"?4*targetClosure*outerMetric:loaded)*Math.max(upperShare,1-upperShare);
    if (!Number.isFinite(maxDose) || maxDose/(spacing*Math.SQRT1_2) > MAX_WAFER_SUBSTEPS)
      throw new Error(`The wafer dose can require more than ${MAX_WAFER_SUBSTEPS} surface substeps per bite at this grid spacing. Reduce the food abrasion coefficient, yield pressure, or bite travel.`);
  }
  if (headOnWear !== undefined) validateHeadOnWear(headOnWear, forceStop);
  if (options?.trackContacts && !forceStop) throw new Error("Pressure maps require a bite-force or hinge-torque target and contact stiffness.");
  const scratch = workspaceFor(state), initialChanges = scratch.materialChanges;
  const tracker = forceStop && (options?.trackContacts || headOnWear)
    ? (scratch.tracker ??= new BiteContactTracker()) : undefined;
  if (!tracker) scratch.tracker = undefined;
  let observe = options?.observeSegment;
  if (tracker) {
    tracker.beginBite();
    observe = s => {
      tracker.record(s.cell, s.upperIndex, s.lowerIndex, Math.max(s.startNormalIndentation, s.endNormalIndentation),
        s.slidingDistance, s.loadedTravel, s.unresolvedAxes !== 0, s.normalTravel);
      options?.observeSegment?.(s);
    };
  }
  const startUpper = state.removedUpperVolume, startLower = state.removedLowerVolume;
  const food = options?.foodWafer;
  const wafer = food && forceStop && new FoodWaferBite(state as HingeWearState,targetClosure,food,forceStop.contactStiffness,options?.captureWaferPreview);
  const reaction = closeSlidingJaw(state, targetClosure, upperShare, forceStop, observe, wafer);
  const peakClosure = state.closure, peakDeflection = state.slidingMaxDeflection ?? 0;
  const contactLimited = state.slidingLoadLimited === true, limitReason = state.slidingLimitReason, limitCell = state.slidingLimitCell;
  const peakUpper = state.removedUpperVolume, peakLower = state.removedLowerVolume;
  reopenSlidingJaw(state, upperShare, scratch, observe);
  const reopenedUpper = state.removedUpperVolume, reopenedLower = state.removedLowerVolume;
  let pendingRepeat = false;
  if (tracker && forceStop) tracker.finishBite(forceStop.contactStiffness);
  // Apply the cycle's pressure loss after unloading. Its peak force belongs to
  // the measured stroke; the next bite uses the relaxed, newly receded caps.
  if (headOnWear && tracker && forceStop) {
    pendingRepeat = applyPressureFatigue(state, scratch, tracker, headOnWear, forceStop.contactStiffness, upperShare);
    scratch.headOnUpperVolume += state.removedUpperVolume - reopenedUpper;
    scratch.headOnLowerVolume += state.removedLowerVolume - reopenedLower;
  }
  const afterFatigueUpper = state.removedUpperVolume, afterFatigueLower = state.removedLowerVolume;
  const waferPreview=wafer&&options?.captureWaferPreview
    ?wafer.preview(peakClosure,(upper,cell)=>waferFaceSlope(state,upper,cell),options.waferUpperTips):undefined;
  if (wafer) {
    wafer.applyWear(peakClosure,upperShare,(upper,cell) => waferFaceSlope(state,upper,cell),(upper,cell,travel) => {
      removeMaterial(state,scratch,cell,travel,upper ? 1 : 0);
    });
    if (state.removedUpperVolume !== afterFatigueUpper || state.removedLowerVolume !== afterFatigueLower)
      scratch.cachedSlope.fill(0);
    state.waferUpperVolume = (state.waferUpperVolume ?? 0) + (state.removedUpperVolume - afterFatigueUpper);
    state.waferLowerVolume = (state.waferLowerVolume ?? 0) + (state.removedLowerVolume - afterFatigueLower);
  }
  return {
    peakClosure, peakDeflection, contactLimited, limitReason, limitCell,
    ...(waferPreview?{waferPreview}:{}),
    ...reaction,
    closingUpperVolume: peakUpper - startUpper, closingLowerVolume: peakLower - startLower,
    openingUpperVolume: reopenedUpper - peakUpper, openingLowerVolume: reopenedLower - peakLower,
    ...(headOnWear && { headOnWear: { ...headOnWear }, headOnUpperVolume: afterFatigueUpper - reopenedUpper,
      headOnLowerVolume: afterFatigueLower - reopenedLower }),
    ...(headOnWear || scratch.headOnUpperVolume || scratch.headOnLowerVolume ? {
      cumulativeHeadOnUpperVolume: scratch.headOnUpperVolume, cumulativeHeadOnLowerVolume: scratch.headOnLowerVolume,
    } : {}),
    ...(wafer && food && {foodWafer:{...food}, waferReversalTorque:wafer.moment.sample(peakClosure,peakClosure,false).total,
      waferUpperVolume:state.removedUpperVolume-afterFatigueUpper, waferLowerVolume:state.removedLowerVolume-afterFatigueLower}),
    ...(wafer || state.waferUpperVolume || state.waferLowerVolume ? {cumulativeWaferUpperVolume:state.waferUpperVolume ?? 0,
      cumulativeWaferLowerVolume:state.waferLowerVolume ?? 0} : {}),
    stalled: scratch.materialChanges === initialChanges && !pendingRepeat,
  };
}

/** Display-only loaded shape. Share recoverable indentation equally between
 * the solids, redistributing if a thin cap cannot take half. Move each color
 * baseline by the same elastic offset so pristine compressed caps stay pristine.
 * Geometry export and removed-volume accounting use the original relaxed state. */
export function loadedSlidingWearState<T extends WearState>(state: T): T {
  if (!state.slidingWear || !(state.slidingMaxDeflection ?? 0)) return state;
  const columns = state.columns.map(column => {
    const u = column.upper[column.upperStart], l = column.lower[column.lowerEnd];
    if (!u || !l) return column;
    const indentation = state.closure - (u.min - l.max);
    if (indentation <= 0) return column;
    const upperDepth = Math.min(u.max - u.min, Math.max(indentation / 2, indentation - (l.max - l.min)));
    const lowerDepth = Math.min(l.max - l.min, indentation - upperDepth);
    const upper = column.upper.slice(), lower = column.lower.slice();
    upper[column.upperStart] = { ...u, min: u.min + upperDepth, initialMin: u.initialMin + upperDepth };
    lower[column.lowerEnd] = { ...l, max: l.max - lowerDepth, initialMax: l.initialMax - lowerDepth };
    return { ...column, upper, lower };
  });
  return { ...state, columns };
}

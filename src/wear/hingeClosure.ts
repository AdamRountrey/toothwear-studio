import {
  applyContactWear, getWearSnapshot, prepareWearColumns, validateGeometry,
  type PrepareWearOptions, type WearGeometry, type WearState, type WearSurface
} from "./engine";
import { sampleHingeColumns } from "./hingeSampling";
import { jawHingeOrigin } from "./hingeReference";
import { validateContactSpread } from "./gaussianContact";
import { validateSlidingWear } from "./slidingWear";
import type { Vec3 } from "./crownRows";

export interface HingeClosureSettings {
  /** Posterior horizontal setback from the back lower crown, in model units. */
  distance: number;
  /** Vertical displacement of the hinge from the same point; positive is up. */
  offset: number;
}

export interface HingeWearState extends WearState {
  hinge: HingeClosureSettings & { origin: Vec3; rearPoint: Vec3; referenceRadius: number };
}

/**
 * A Z-axis hinge sends each material point along its own circle at constant
 * radius and Z. Material is sampled once on these circles. A rigid angle
 * changes every angular interval by the same amount, even as its world X and Y
 * both change. This gives the straight solver's event ordering on the true
 * circular paths, including first touch and any gaps behind an exhausted cap.
 */
export function prepareHingeWear(
  upper: WearGeometry, lower: WearGeometry, options: PrepareWearOptions,
  settings: HingeClosureSettings, rearPoint: Vec3
): HingeWearState {
  const { spacing, maxColumns = 300_000, onProgress } = options;
  const { distance, offset } = settings;
  if (!Number.isFinite(distance) || distance <= 0 || !Number.isFinite(offset) || !rearPoint.every(Number.isFinite))
    throw new Error("Use a positive hinge distance and a finite vertical offset.");
  if (!Number.isFinite(spacing) || spacing <= 0 || !Number.isSafeInteger(maxColumns) || maxColumns <= 0)
    throw new Error("Choose a positive finite grid spacing and column budget.");
  if (options.startingGap != null && (!Number.isFinite(options.startingGap) || options.startingGap < 0))
    throw new Error("Starting gap must be finite and nonnegative.");
  validateContactSpread(spacing, options.contactSpread ?? 0);
  validateSlidingWear(options);
  if ((options.chipThickness ?? 0) !== 0)
    throw new Error("Hinged closure requires thin-wall chipping to be zero.");
  const origin = jawHingeOrigin(rearPoint, settings);
  const referenceRadius = Math.hypot(distance, offset);
  const bounds = [validateGeometry(upper, "Upper row"), validateGeometry(lower, "Lower row")];
  let minRadius = Infinity, maxRadius = 0, minZ = Infinity, maxZ = -Infinity;
  for (const box of bounds) {
    const dx = box.minX - origin[0];
    if (!(dx > 0)) throw new Error("Move the hinge farther back so both toothrows and their bases are anterior to its axis.");
    // The minimum can lie inside a triangle; vertex radii alone would miss it.
    const dy = Math.max(0, origin[1] - box.maxY, box.minY - origin[1]);
    minRadius = Math.min(minRadius, Math.hypot(dx, dy));
    maxRadius = Math.max(maxRadius, Math.hypot(box.maxX - origin[0], Math.max(Math.abs(box.minY - origin[1]), Math.abs(box.maxY - origin[1]))));
    minZ = Math.min(minZ, box.minZ);
    maxZ = Math.max(maxZ, box.maxZ);
  }
  const originX = Math.floor(minRadius / spacing) * spacing;
  const originZ = Math.floor(minZ / spacing) * spacing;
  const nx = Math.max(1, Math.ceil((maxRadius - originX) / spacing));
  const nz = Math.max(1, Math.ceil((maxZ - originZ) / spacing));
  if (!Number.isSafeInteger(nx * nz) || nx * nz > maxColumns)
    throw new Error("The hinged grid exceeds the column budget. Increase grid spacing.");
  const grid = { originX, originZ, nx, nz, spacing };
  const upperRaster = sampleHingeColumns(upper, grid, spacing * 1e-8, origin, referenceRadius,
    fraction => onProgress?.(fraction * 0.45, "Sampling upper closing arcs"), options.slidingWear);
  const lowerRaster = sampleHingeColumns(lower, grid, spacing * 1e-8, origin, referenceRadius,
    fraction => onProgress?.(0.45 + fraction * 0.45, "Sampling lower closing arcs"), options.slidingWear);
  const state = prepareWearColumns(grid, upperRaster, lowerRaster, options, referenceRadius);
  // The solver orders one unwrapped approach. A gap of a full revolution
  // would let occupied material meet an earlier periodic copy of the row.
  const firstGap = state.firstContactClosure / referenceRadius;
  if (firstGap >= Math.PI || Math.abs(state.initialOpening / referenceRadius) >= Math.PI)
    throw new Error("Reduce the starting gap or adjust the setup to keep the jaw within a half turn of the configured pose.");
  return { ...state, hinge: { distance, offset, origin, rearPoint: [...rearPoint], referenceRadius } };
}

export function advanceHingeWear(state: HingeWearState, target: number, upperShare: number): void {
  if (!Number.isFinite(target) || target < state.closure)
    throw new Error("Closure must be finite and cannot decrease. Reset to move backwards.");
  if (!Number.isFinite(upperShare) || upperShare < 0 || upperShare > 1)
    throw new Error("Upper wear share must be between zero and one.");
  applyContactWear(state, target, upperShare);
}

// The cross-section normal to each arc has area dr dz. Only volumes need
// the extra r/R metric factor, which prepareWearColumns supplies per column.
export const hingeSnapshot = getWearSnapshot;

/** The same piecewise-linear arc is used by the mesher and contact overlays. */
export function hingeSurfaceBasis(state: HingeWearState, row: "upper" | "lower") {
  const { referenceRadius } = state.hinge;
  // Keep the upper fixed in the configured world frame. The interval solver
  // accounts for seating on the upper side; physically it opens the lower jaw.
  const seating = row === "upper" ? state.initialOpening : 0;
  const rotation = row === "lower" ? (state.closure - state.initialOpening) / referenceRadius : 0;
  const maxRadius = state.grid.originX + state.grid.nx * state.grid.spacing;
  // Sagitta r (1-cos(Δθ/2)) <= pitch/100. One knot step in solver coordinates.
  const angleStep = Math.min(0.1, Math.sqrt(0.08 * state.grid.spacing / maxRadius));
  const step = angleStep * referenceRadius;
  const knots = new Map<number, [number, number]>();
  function direction(knot: number): [number, number] {
    let result = knots.get(knot);
    if (!result) {
      const angle = knot * angleStep + rotation;
      result = [Math.cos(angle), Math.sin(angle)];
      knots.set(knot, result);
    }
    return result;
  }
  function edgeDirection(travel: number) {
    const coordinate = travel / step, knot = Math.floor(coordinate);
    const fraction = coordinate - knot;
    const first = direction(knot), last = direction(knot + 1);
    const x = first[0] + fraction * (last[0] - first[0]);
    const y = first[1] + fraction * (last[1] - first[1]);
    const length = Math.hypot(x, y);
    return { x, y, nx: x / length, ny: y / length };
  }
  return { seating, step, edgeDirection };
}

/**
 * Convert the mesher's rectangle pairs to world coordinates. Long circular
 * walls (especially the base sides) need intermediate vertices. Use a common
 * inscribed polygon for each row so partially covered neighboring rectangles
 * share the very same edge even when one side has an extra endpoint.
 */
export function hingeWorldGeometry(state: HingeWearState, mesh: WearSurface, row: "upper" | "lower"): WearSurface {
  const { origin } = state.hinge;
  const { seating, step, edgeDirection } = hingeSurfaceBasis(state, row);
  const p = mesh.positions, n = mesh.normals, color = mesh.colors;
  let totalQuads = 0;
  function bounds(start: number) {
    // In a pair [A,B,C,A,C,D], A and C are opposite corners.
    const a = p[start + 1] - seating, c = p[start + 7] - seating;
    const lo = Math.min(a, c), hi = Math.max(a, c);
    const firstKnot = Math.floor(lo / step) + 1;
    const count = Math.max(1, Math.ceil(hi / step) - firstKnot + 1);
    return { lo, hi, firstKnot, count };
  }
  for (let start = 0; start < p.length; start += 18) totalQuads += bounds(start).count;
  const positions = new Float32Array(totalQuads * 18);
  const normals = new Float32Array(positions.length), colors = new Float32Array(positions.length);
  let write = 0;
  for (let start = 0; start < p.length; start += 18) {
    const { lo, hi, firstKnot, count } = bounds(start);
    let lowDirection = edgeDirection(lo);
    for (let strip = 0; strip < count; strip++) {
      const stripHi = strip + 1 === count ? hi : (firstKnot + strip) * step;
      const highDirection = stripHi === lo ? lowDirection : edgeDirection(stripHi);
      for (let vertex = 0; vertex < 6; vertex++) {
        const i = start + 3 * vertex, radius = p[i];
        const basis = p[i + 1] - seating === lo ? lowDirection : highDirection;
        positions[write] = origin[0] + radius * basis.x;
        positions[write + 1] = origin[1] + radius * basis.y;
        positions[write + 2] = p[i + 2];
        // Mesher normals are the three orthogonal polar basis directions.
        normals[write] = n[i] * basis.nx - n[i + 1] * basis.ny;
        normals[write + 1] = n[i] * basis.ny + n[i + 1] * basis.nx;
        normals[write + 2] = n[i + 2];
        colors[write] = color[i]; colors[write + 1] = color[i + 1]; colors[write + 2] = color[i + 2];
        write += 3;
      }
      lowDirection = highDirection;
    }
  }
  return { positions, normals, colors };
}

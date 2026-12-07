import { MIN_SLOPE_NORMAL_COMPONENT, solidIntervalsFromHits, triangleUnitNormal, type ColumnCrossing, type WearGeometry, type WearGrid } from "./engine";
import type { Vec3 } from "./crownRows";

/**
 * A point rotating about Z keeps its radius and Z. Sample the original planar
 * facets on those circular paths, including large facets on the support base.
 * At a sampled Z a triangle cuts a line segment. Its intersections with each
 * sampled radius are angular entry/exit events, analogous to a vertical ray's
 * Y crossings in translation mode.
 */
export function sampleHingeColumns(
  geometry: WearGeometry, grid: WearGrid, epsilon: number, origin: Vec3,
  referenceRadius: number, progress: (fraction: number) => void, captureSlopes = false
) {
  const { positions, indices } = geometry;
  const corners = indices?.length ?? positions.length / 3;
  const { originX, originZ, spacing, nx, nz } = grid;
  const hits: Array<ColumnCrossing[] | undefined> = new Array(nx * nz);
  const firstRadius = originX + 0.500013 * spacing;
  const firstZ = originZ + 0.500029 * spacing;
  const firstRadiusIndex = (r: number) => Math.max(0, Math.min(nx, Math.ceil((r - firstRadius) / spacing)));
  const sliceEdge = (low: number, high: number, z: number, axis: number) =>
    positions[low + axis] + (positions[high + axis] - positions[low + axis]) *
    ((z - positions[low + 2]) / (positions[high + 2] - positions[low + 2]));

  function sampleSegment(ax: number, ay: number, bx: number, by: number, zIndex: number, normal?: Vec3) {
    const dx = bx - ax, dy = by - ay;
    const length = Math.hypot(dx, dy);
    if (length === 0) return;
    const ux = dx / length, uy = dy / length;
    const along = -(ax * ux + ay * uy);
    const perpendicular = Math.abs(ax * uy - ay * ux);
    const startR = Math.hypot(ax, ay), endR = Math.hypot(bx, by);
    // Split at the point nearest the hinge. One facet can cross the same
    // circle twice even when both ends of its segment lie outside that circle.
    const minR = along <= 0 ? startR : along >= length ? endR : perpendicular;
    const first = firstRadiusIndex(minR);
    function recordBranch(endRadius: number, sign: number) {
      // Half-open in radius: a shared vertex is owned once for a crossing,
      // or yields opposite signs for a tangency. The winding sum cancels it.
      const stop = firstRadiusIndex(endRadius);
      for (let i = first; i < stop; i++) {
        const radius = firstRadius + i * spacing;
        const fromFoot = Math.sqrt(Math.max(0, (radius - perpendicular) * (radius + perpendicular)));
        const distance = along + sign * fromFoot;
        const x = ax + distance * ux, y = ay + distance * uy;
        const hit: ColumnCrossing = { y: referenceRadius * Math.atan2(y, x), direction: sign };
        if (normal && radius > 0) {
          const nr = (normal[0] * x + normal[1] * y) / radius;
          const nt = (normal[1] * x - normal[0] * y) / radius;
          if (Math.abs(nt) > MIN_SLOPE_NORMAL_COMPONENT) {
            // Plane differential: nr dr + r nt dθ + nz dz = 0.
            const scale = -referenceRadius / (radius * nt);
            hit.slope = [scale * nr, scale * normal[2]];
          }
        }
        (hits[zIndex * nx + i] ??= []).push(hit);
      }
    }
    if (along > 0) recordBranch(startR, -1);
    if (along < length) recordBranch(endR, 1);
  }

  for (let corner = 0; corner < corners; corner += 3) {
    if (corner % 24576 === 0) progress(corner / corners);
    const a = (indices?.[corner] ?? corner) * 3;
    const b = (indices?.[corner + 1] ?? corner + 1) * 3;
    const c = (indices?.[corner + 2] ?? corner + 2) * 3;
    const az = positions[a + 2], bz = positions[b + 2], cz = positions[c + 2];
    const first = Math.max(0, Math.ceil((Math.min(az, bz, cz) - firstZ) / spacing));
    const stop = Math.min(nz, Math.ceil((Math.max(az, bz, cz) - firstZ) / spacing));
    const normal = captureSlopes && first < stop ? triangleUnitNormal(positions, a, b, c) : undefined;
    for (let j = first; j < stop; j++) {
      const z = firstZ + j * spacing;
      // Traverse the oriented triangle to pick the rising and falling edge.
      // Evaluate both low-to-high for identical rounding on shared edges.
      let low1: number, high1: number, low2: number, high2: number;
      if (az <= z && z < bz) { low1 = a; high1 = b; }
      else if (bz <= z && z < cz) { low1 = b; high1 = c; }
      else { low1 = c; high1 = a; }
      if (bz <= z && z < az) { low2 = b; high2 = a; }
      else if (cz <= z && z < bz) { low2 = c; high2 = b; }
      else { low2 = a; high2 = c; }
      sampleSegment(sliceEdge(low1, high1, z, 0) - origin[0], sliceEdge(low1, high1, z, 1) - origin[1],
        sliceEdge(low2, high2, z, 0) - origin[0], sliceEdge(low2, high2, z, 1) - origin[1], j, normal);
    }
  }
  progress(1);
  return solidIntervalsFromHits(hits, epsilon);
}

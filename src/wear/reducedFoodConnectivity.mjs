/** A bounded search for neighboring pinch supports, in physical millimetres.
 * This selects topology only. The force kernel must still test the moving tooth
 * corridor along every path and resolve support slip and material failure. */
export const NEIGHBOR_MAX_SPAN_MM = 45;

/** One longitudinal material lane per Z cell and per individual leaf. Supports
 * are the earliest-closing samples of contiguous contact patches. Only adjacent
 * patches on the same uninterrupted leaf footprint are joined: never all pairs.
 *
 * `upperSiteIndex` is the left endpoint and `lowerSiteIndex` the right endpoint,
 * retaining the kernel's endpoint naming. Their physical reaction direction is
 * determined later. Each physical bridge is emitted once, not in both directions.
 */
export function buildNeighborPinchBridges(geometry) {
  const { sites, grid, spacing, checkThroughMm } = geometry;
  if (!(Number.isInteger(grid.nx) && grid.nx > 0 && Number.isInteger(grid.nz) && grid.nz > 0
    && Number.isFinite(spacing) && spacing > 0 && Number.isFinite(checkThroughMm)))
    throw new Error("Invalid neighboring food-support grid.");

  const rows = new Map();
  for (let index = 0; index < sites.length; index++) {
    const { cell } = sites[index].node;
    if (!Number.isInteger(cell) || cell < 0 || cell >= grid.nx * grid.nz)
      throw new Error("Food support lies outside its grid.");
    const row = Math.floor(cell / grid.nx);
    if (!rows.has(row)) rows.set(row, []);
    rows.get(row).push(index);
  }

  const candidates = [];
  // Sorting is confined to occupied rows. No full-grid array or pairwise search
  // is needed; the subsequent three leaf scans are linear in footprint size.
  for (const row of [...rows.keys()].sort((a, b) => a - b)) {
    const indices = rows.get(row).sort((a, b) => sites[a].node.cell - sites[b].node.cell);
    for (const leafBit of [1, 2, 4]) {
      let segment = [], previousCell = -2, previousPatch;
      let support = -1, firstContact = Infinity, patchStart = -1, patchEnd = -1;

      function finishPatch() {
        if (support < 0) return;
        const patch = { support, sites: segment.slice(patchStart, patchEnd), degree: 0 };
        if (previousPatch) {
          const upperSiteIndex = segment[previousPatch.support], lowerSiteIndex = segment[support];
          const a = sites[upperSiteIndex].node, b = sites[lowerSiteIndex].node;
          const spanMm = Math.hypot(b.x - a.x, b.z - a.z);
          if (spanMm > 0 && spanMm <= NEIGHBOR_MAX_SPAN_MM) {
            previousPatch.degree++;
            patch.degree++;
            candidates.push({ first: previousPatch, second: patch, bridge: {
              upperSiteIndex, lowerSiteIndex,
              pathSiteIndices: segment.slice(previousPatch.support, support + 1),
              firstGripSiteIndices: previousPatch.sites, secondGripSiteIndices: patch.sites,
              leafBit, widthMm: spacing, spanMm,
            } });
          }
        }
        // Even an overlong rejected bridge must not permit a later connection
        // to jump across this intervening support patch.
        previousPatch = patch;
        support = -1;
        firstContact = Infinity;
        patchStart = patchEnd = -1;
      }

      function finishSegment() {
        finishPatch();
        segment = [];
        previousPatch = undefined;
        previousCell = -2;
      }

      for (const index of indices) {
        const node = sites[index].node;
        if (!(node.mask & leafBit)) { finishSegment(); continue; }
        if (node.cell !== previousCell + 1) finishSegment();
        segment.push(index);
        previousCell = node.cell;
        const q = (node.hi - node.lo - node.total) / node.metric;
        if (node.metric > 0 && Number.isFinite(q) && q <= checkThroughMm) {
          if (patchStart < 0) patchStart = segment.length - 1;
          patchEnd = segment.length;
          if (q < firstContact) {
            support = segment.length - 1;
            firstContact = q;
          }
        } else finishPatch();
      }
      finishSegment();
    }
  }
  // Allocate grip only after rejected candidates have been removed. Every
  // patch's incident bridges share at most its available local grip; the force
  // kernel additionally apportions overlapping stacks between individual leaves.
  return candidates.map(({ first, second, bridge }) => ({ ...bridge,
    firstGripShare: 1 / first.degree, secondGripShare: 1 / second.degree }));
}

import type { HingeWearState } from "./hingeClosure";
import type { FoodWaferSettings, WaferSupportLayout, WaferSupportPatch } from "./foodWafer";
import type { UpperTipTraceAudit } from "./upperTipPreview";
import { waferMixPoint, type FoodWaferPreviewPatch, type WaferPoint, type WaferKnot } from "./waferPreview";

interface Node {
  cell: number;
  bed: number;
  area: number;
  lever: number;
  patch: WaferSupportPatch;
}
interface Segment {
  upper: boolean;
  a: Node;
  b: Node;
  fraction: number;
  start: number;
  end: number;
  depth0: number;
  depth1: number;
  slip: number;
}
interface Packet {
  node: Node;
  start: number;
  half: number;
  metric: number;
  segments: Segment[];
}
type Event = { pose: number; change: number };

/** One projected area element of a draped sheet rides on lower supports.
 * Before yield its underside sticks and the contacting skin follows the
 * rising upper flank. At yield the caught upper skin sticks and the basal
 * surface can rub down the lower flank as the tooth advances. These are
 * bounding stick/slip conditions, not measured coefficients of friction. */
export class CarriedWafer {
  private readonly packets: Packet[] = [];
  private readonly free: WaferPoint[] = [];
  private readonly pressureSlope: number;
  constructor(
    private readonly state: HingeWearState,
    private readonly layout: WaferSupportLayout,
    private readonly food: FoodWaferSettings,
    maxClosure: number,
    events: Event[],
    private readonly axialWeight: (distance: number, inverseDepth: number) => number,
    capturePreview = false,
  ) {
    const { grid, hinge } = state, { taps, lower, depth, radius, upper } = layout;
    this.pressureSlope = 2 * food.yieldPressure / food.thickness;
    const nodes = new Map<number, Node>();
    for (const patch of layout.patches) {
      if (!patch.inGrid) continue;
      let lowerTip = -Infinity, area = 0, lever = 0;
      for (const i of patch.sites) {
        const t = taps[i], c = patch.center + t.offset;
        lowerTip = Math.max(lowerTip, lower[c] - t.penalty * depth[c]);
      }
      if (!Number.isFinite(lowerTip)) continue;
      for (const i of patch.sites) {
        const t = taps[i], c = patch.center + t.offset;
        const weight = t.weight * axialWeight(lowerTip - lower[c], 1 / depth[c]);
        area += weight;
        lever += weight * radius[c];
      }
      if (area > 0) nodes.set(patch.center, { cell: patch.center, bed: lowerTip, area, lever: lever / area, patch });
    }
    const nextUpper = new Map<number, Node>(), nextLower = new Map<number, Node>();
    const next = (a: Node, onUpper: boolean) => {
      const cache = onUpper ? nextUpper : nextLower;
      let best = cache.get(a.cell);
      if (best) return best;
      best = a;
      let bestGradient = 0;
      const nx = grid.nx, x = a.cell % nx, cap = onUpper ? state.columns[a.cell].upper[layout.upperIndex[a.cell]] : undefined;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dz) || x + dx < 0 || x + dx >= nx) continue;
        const b = nodes.get(a.cell + dz * nx + dx);
        if (!b) continue;
        if (onUpper) {
          const other = state.columns[b.cell].upper[layout.upperIndex[b.cell]];
          if (!cap || !other || other.min >= cap.max || cap.min >= other.max) continue;
        }
        const rise = onUpper ? upper[b.cell] - upper[a.cell] : a.bed - b.bed;
        const gradient = rise / Math.hypot(dx, dz);
        if (gradient > bestGradient) {
          bestGradient = gradient;
          best = b;
        }
      }
      cache.set(a.cell, best);
      return best;
    };
    let segmentCount = 0;
    for (const node of nodes.values()) {
      const gap = upper[node.cell] - node.bed, metric = node.lever / hinge.referenceRadius;
      if (!(gap > 0) || !Number.isFinite(gap)) continue;
      const length = Math.min(gap * metric, food.thickness), half = length / 2, start = Math.max(0, gap - length / metric);
      if (!(start < maxClosure) || !(half > 0)) continue;
      const packet: Packet = { node, half, start, metric, segments: [] };
      let c = start, d = 0;
      for (const onUpper of [true, false]) {
        const endDepth = onUpper ? half : length;
        let a = node;
        while (d < endDepth) {
          let b = c < maxClosure ? next(a, onUpper) : a;
          const dy = (onUpper ? upper[b.cell] - upper[a.cell] : a.bed - b.bed) * metric;
          const dr = (b.cell % grid.nx - a.cell % grid.nx) * grid.spacing;
          const dz = (Math.floor(b.cell / grid.nx) - Math.floor(a.cell / grid.nx)) * grid.spacing;
          const lateral = Math.hypot(dr, dz);
          // Orthogonal projection of the closing velocity onto this facet.
          // For each mm of remaining crush, a slope s permits s mm lateral
          // motion and requires (1+s²) mm of axial approach.
          const slope = lateral ? dy / lateral : 0;
          const need = endDepth - d;
          let crush = need, fraction = 0;
          if (slope > 0) {
            const edgeCrush = lateral / slope;
            crush = Math.min(need, edgeCrush);
            fraction = Math.min(1, need / edgeCrush);
          } else b = a;
          const d1 = crush >= need ? endDepth : d + crush;
          const end = c + (d1 - d + dy * fraction) / metric;
          if (!(end > c && d1 > d)) throw Error("Carried food facet travel is below numerical resolution.");
          const slip = Math.hypot(lateral, dy) * fraction;
          packet.segments.push({ upper: onUpper, a, b, start: c, end, depth0: d, depth1: d1, fraction, slip });
          // Return the packet force to its original lower supports. Their
          // weighted lever is held through this short, local puncture event.
          const slopeMoment = (onUpper ? 1 : -1) * this.pressureSlope * (d1 - d) / (end - c) * node.area * grid.spacing ** 2 * node.lever;
          events.push({ pose: c, change: slopeMoment }, { pose: end, change: -slopeMoment });
          a = b;
          c = end;
          d = d1;
          if (++segmentCount > 1_000_000) throw Error("The carried wafer exceeds the route budget. Increase grid spacing or reduce the food thickness or closure.");
        }
      }
      this.packets.push(packet);
    }
    if (capturePreview) {
      // Unopposed food never enters the torque solve. Keep a bounded spatial
      // sample of material riding on exposed lower surfaces for the preview.
      const active = new Set(this.packets.map(p => p.node.cell));
      const cells: number[] = [];
      for (let i = 0; i < state.columns.length; i++) {
        const col = state.columns[i], bed = col.lower[col.lowerEnd]?.max, roof = col.upper[col.upperStart]?.min ?? Infinity;
        if (bed === undefined || active.has(i)) continue;
        const r = grid.originX + (i % grid.nx + .5) * grid.spacing;
        if (roof - bed > maxClosure + food.thickness * hinge.referenceRadius / r) cells.push(i);
      }
      for (let i = 0, n = Math.min(64, cells.length); i < n; i++) {
        const cell = cells[Math.floor((i + .5) * cells.length / n)], col = state.columns[cell];
        this.free.push([
          grid.originX + (cell % grid.nx + .5) * grid.spacing,
          col.lower[col.lowerEnd].max,
          grid.originZ + (Math.floor(cell / grid.nx) + .5) * grid.spacing,
        ]);
      }
    }
  }
  /** Integrate pressure times physical tangential distance over the traced
   * portion of each facet. k F ds gives lost volume. The packet's projected
   * area and the receiving column's projected area cancel; dividing by r/R
   * converts volume per area to cap travel. No second slope factor is due.
   * Linear weights distribute loss along the path and onto basal supports. */
  deposit(peak: number, upperShare: number, amounts: Map<number, number>[]) {
    const k = this.food.abrasionCoefficient;
    if (!k) return;
    const supportDose = new Map<Node, number>();
    const add = (upper: boolean, n: Node, dose: number) => {
      if (!dose) return;
      if (!upper) {
        supportDose.set(n, (supportDose.get(n) ?? 0) + dose);
        return;
      }
      if (this.state.columns[n.cell].upperStart !== this.layout.upperIndex[n.cell]) return;
      const capTravel = dose * this.state.hinge.referenceRadius / this.layout.radius[n.cell];
      amounts[0].set(n.cell, (amounts[0].get(n.cell) ?? 0) + capTravel);
    };
    for (const p of this.packets) {
      if (peak <= p.start) continue;
      let depth = p.half * 2;
      for (const s of p.segments) {
        if (peak < s.end) {
          depth = s.depth0 + (s.depth1 - s.depth0) * (peak - s.start) / (s.end - s.start);
          break;
        }
      }
      const residual = Math.max(0, 2 * (depth - p.half));
      for (const s of p.segments) {
        if (s.start >= peak) break;
        if (!s.slip) continue;
        const trunc = Math.min(1, (peak - s.start) / (s.end - s.start));
        const scale = 2 * (s.upper ? upperShare : 1 - upperShare) * k * p.node.area * s.slip;
        const integrate = (a: number, b: number, unload: boolean) => {
          if (b <= a) return;
          const pressure = (t: number) => {
            const d = s.depth0 + (s.depth1 - s.depth0) * t;
            return this.pressureSlope * (unload ? Math.max(0, d - residual) : Math.min(d, 2 * p.half - d));
          };
          const pa = pressure(a), pb = pressure(b);
          const dose = scale * (b - a) * (pa + pb) / 2;
          const endDose = scale * (b - a) * s.fraction * ((2 * a + b) * pa + (a + 2 * b) * pb) / 6;
          add(s.upper, s.a, Math.max(0, dose - endDose));
          add(s.upper, s.b, endDose);
        };
        integrate(0, trunc, false);
        const begin = Math.max(0, (residual - s.depth0) / (s.depth1 - s.depth0));
        integrate(begin, trunc, true);
      }
    }
    const { taps, lower, depth, lowerIndex } = this.layout;
    for (const [n, dose] of supportDose) {
      for (const i of n.patch.sites) {
        const t = taps[i], cell = n.cell + t.offset;
        if (this.state.columns[cell].lowerEnd !== lowerIndex[cell]) continue;
        const w = t.weight * this.axialWeight(n.bed - lower[cell], 1 / depth[cell]) / n.area;
        const capTravel = dose * w * this.state.hinge.referenceRadius / this.layout.radius[cell];
        if (w > 0) amounts[1].set(cell, (amounts[1].get(cell) ?? 0) + capTravel);
      }
    }
  }
  previewPatches(limit: number, peak: number, audit?: UpperTipTraceAudit): FoodWaferPreviewPatch[] {
    const { grid, hinge } = this.state;
    const point = (n: Node, h: number): WaferPoint => [
      grid.originX + (n.cell % grid.nx + .5) * grid.spacing,
      h,
      grid.originZ + (Math.floor(n.cell / grid.nx) + .5) * grid.spacing,
    ];
    const out: FoodWaferPreviewPatch[] = [];
    const picked: Packet[] = [];
    const trace = (p: Packet): FoodWaferPreviewPatch => {
      let bottom = point(p.node, p.node.bed), top = point(p.node, this.layout.upper[p.node.cell] - p.start), u = 0, l = 0;
      const knots: WaferKnot[] = [{ closure: 0, bottom, top, pressure: 0, compression: 0, upperSlipMm: u, lowerSlipMm: l }];
      top = point(p.node, this.layout.upper[p.node.cell]);
      if (p.start > 0) knots.push({ closure: p.start, bottom: point(p.node, p.node.bed + p.start), top, pressure: 0, compression: 0, upperSlipMm: u, lowerSlipMm: l });
      for (const s of p.segments) {
        if (s.upper) {
          top = waferMixPoint(point(s.a, this.layout.upper[s.a.cell]), point(s.b, this.layout.upper[s.b.cell]), s.fraction);
          bottom = point(p.node, p.node.bed + s.end);
          u += s.slip;
        } else {
          bottom = waferMixPoint(point(s.a, s.a.bed + s.end), point(s.b, s.b.bed + s.end), s.fraction);
          l += s.slip;
        }
        knots.push({
          closure: s.end,
          bottom,
          top,
          compression: s.depth1,
          pressure: this.pressureSlope * Math.min(s.depth1, 2 * p.half - s.depth1),
          upperSlipMm: u,
          lowerSlipMm: l,
        });
      }
      return { knots, tear: knots[knots.length - 1].closure, peakCompression: p.half };
    };
    if (audit) {
      this.packets.forEach((p, index) => { if (p.start < peak) audit.observe(index, trace(p)); });
      for (const example of audit.examples) {
        if (example.patchIndex === null) continue;
        const packet = this.packets[example.patchIndex];
        if (!picked.includes(packet)) picked.push(packet);
        example.patchIndex = picked.indexOf(packet);
      }
    }
    const reserved = new Set(picked);
    const room = limit - this.free.length - picked.length;
    const rest = reserved.size ? this.packets.filter(p => !reserved.has(p)) : this.packets;
    if (rest.length <= room) picked.push(...rest);
    else {
      // Reserve actual loading when the bite reverses near the starting pose.
      const engaged = rest.filter(p => p.start < peak), free = rest.filter(p => p.start >= peak);
      const freeCount = Math.min(free.length, Math.max(Math.floor(room / 3), room - engaged.length));
      for (const [items, n] of [[engaged, Math.min(engaged.length, room - freeCount)], [free, freeCount]] as const) {
        for (let i = 0; i < n; i++) picked.push(items[Math.floor((i + .5) * items.length / n)]);
      }
    }
    for (const packet of picked) out.push(trace(packet));
    for (const [r, h, z] of this.free) {
      const arcThickness = this.food.thickness * hinge.referenceRadius / r;
      const knots = [0, Math.max(peak, Number.EPSILON)].map(closure => ({
        closure,
        bottom: [r, h + closure, z] as WaferPoint,
        top: [r, h + closure + arcThickness, z] as WaferPoint,
        compression: 0,
        pressure: 0,
        upperSlipMm: 0,
        lowerSlipMm: 0,
      }));
      out.push({ knots, tear: Infinity, peakCompression: this.food.thickness / 2 });
    }
    return out;
  }
}

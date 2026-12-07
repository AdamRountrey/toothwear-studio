export const HEAD_ON_MAX_SLIP = 0.025;
export const HEAD_ON_MAX_TANGENTIAL_SHARE = 0.25;

export interface BiteContactMapRow {
  /** Actual material removed on the exposed layer of this grid cell over completed bites (mm³). */
  foodWear?: Float32Array;
  directWear?: Float32Array;
  /** Four XYZ corners per patch, in perimeter order, in its worn mesh's frame. */
  corners: Float32Array;
  /** Peak normal pressure in N/u² and total loaded tangential travel in u on the last completed bite. */
  pressure: Float32Array;
  slip: Float32Array;
  /** Permanent normal recession (u) on this row due to cyclic pressure wear in this bite. */
  pressureWear: Float32Array;
  /** A nonzero value marks an incomplete tangent estimate on the displayed bite. */
  unresolved: Uint8Array;
  /** Number of qualifying bites over this exposed patch's lifetime. */
  repeats: Uint32Array;
}

export interface BiteContactMap {
  bite: number;
  pressureCutoff: number;
  upper: BiteContactMapRow;
  lower: BiteContactMapRow;
}

interface PairExposure {
  cell: number;
  upperIndex: number;
  lowerIndex: number;
  bite: number;
  peakNormalIndentation: number;
  /** Physical normal travel per unit of solver travel at the pressure peak. */
  normalTravel: number;
  slip: number;
  loadedTravel: number;
  unresolved: boolean;
  pressure: number;
  repeats: number;
  consecutiveHeadOn: number;
  lastQualifyingBite: number;
}

export interface SurfaceExposure {
  cell: number;
  layer: number;
  lastLoadedBite: number;
  lastQualifyingBite: number;
  repeats: number;
  pressure: number;
  slip: number;
  pressureWear: number;
  unresolved: boolean;
}

/** Intervals are consumed monotonically. Keep only one current opposing pair
 * and one surface per side per previously contacted cell, independent of the
 * number of bites. The active list retains any pair consumed within this bite
 * until its pressure and both strokes' slip have been classified together. */
export class BiteContactTracker {
  private readonly pairs = new Map<number, PairExposure>();
  private readonly active: PairExposure[] = [];
  private pressures = new Float64Array(0);
  private readonly surfaces = { upper: new Map<number, SurfaceExposure>(), lower: new Map<number, SurfaceExposure>() };
  readonly qualifyingPairs: PairExposure[] = [];
  bite = 0;
  pressureCutoff = 0;

  /** Every real pair loaded on the last stroke, including pairs outside the display cutoffs. */
  get loadedPairs(): readonly PairExposure[] { return this.active; }

  beginBite() {
    this.bite++;
    this.active.length = 0;
    this.qualifyingPairs.length = 0;
  }

  record(cell: number, upperIndex: number, lowerIndex: number, peakNormalIndentation: number,
    slip: number, loadedTravel: number, unresolved: boolean, normalTravel: number) {
    if (!(loadedTravel > 0) || !(peakNormalIndentation > 0)) return;
    let p = this.pairs.get(cell);
    if (!p || p.upperIndex !== upperIndex || p.lowerIndex !== lowerIndex) {
      p = { cell, upperIndex, lowerIndex, bite: 0, peakNormalIndentation: 0, normalTravel: 0, slip: 0,
        loadedTravel: 0, unresolved: false, pressure: 0, repeats: 0, consecutiveHeadOn: 0, lastQualifyingBite: 0 };
      this.pairs.set(cell, p);
    }
    if (p.bite !== this.bite) {
      this.active.push(p);
      p.bite = this.bite;
      p.peakNormalIndentation = p.slip = p.loadedTravel = 0;
      p.unresolved = false;
    }
    if (peakNormalIndentation > p.peakNormalIndentation) {
      p.peakNormalIndentation = peakNormalIndentation;
      p.normalTravel = normalTravel;
    }
    p.slip += slip;
    p.loadedTravel += loadedTravel;
    p.unresolved ||= unresolved;
  }

  finishBite(stiffness: number) {
    const n = this.active.length;
    if (n > this.pressures.length) this.pressures = new Float64Array(Math.max(n, this.pressures.length * 2));
    const ordered = this.pressures.subarray(0, n);
    for (let i = 0; i < n; i++) {
      const p = this.active[i];
      ordered[i] = p.pressure = p.peakNormalIndentation * stiffness;
    }
    ordered.sort();
    this.pressureCutoff = n ? ordered[Math.ceil(0.9 * n) - 1] : 0;
    for (const p of this.active) {
      const qualifies = !p.unresolved && p.pressure >= this.pressureCutoff &&
        p.slip <= HEAD_ON_MAX_SLIP && p.slip <= HEAD_ON_MAX_TANGENTIAL_SHARE * p.loadedTravel;
      if (qualifies) {
        p.repeats++;
        p.consecutiveHeadOn = p.lastQualifyingBite === this.bite - 1 ? p.consecutiveHeadOn + 1 : 1;
        p.lastQualifyingBite = this.bite;
        this.qualifyingPairs.push(p);
      }
      this.updateSurface(this.surfaces.upper, p.upperIndex, p, qualifies);
      this.updateSurface(this.surfaces.lower, p.lowerIndex, p, qualifies);
    }
  }

  private updateSurface(surfaces: Map<number, SurfaceExposure>, layer: number, p: PairExposure, qualifies: boolean) {
    let surface = surfaces.get(p.cell);
    if (!surface || surface.layer !== layer) {
      surface = { cell: p.cell, layer, lastLoadedBite: 0, lastQualifyingBite: 0, repeats: 0, pressure: 0, slip: 0,
        pressureWear: 0, unresolved: false };
      surfaces.set(p.cell, surface);
    }
    // For a surviving surface that met successive antagonist layers, select a
    // single real pair for the readout: prefer qualifying, then higher pressure.
    const alreadyQualified = surface.lastQualifyingBite === this.bite;
    if (surface.lastLoadedBite !== this.bite) surface.pressureWear = 0;
    if (surface.lastLoadedBite !== this.bite || (qualifies && !alreadyQualified) ||
      (qualifies === alreadyQualified && p.pressure > surface.pressure)) {
      surface.pressure = p.pressure;
      surface.slip = p.slip;
      surface.unresolved = p.unresolved;
    }
    surface.lastLoadedBite = this.bite;
    if (qualifies && !alreadyQualified) {
      surface.lastQualifyingBite = this.bite;
      surface.repeats++;
    }
  }

  surfaceExposures(row: "upper" | "lower") {
    return this.surfaces[row].values();
  }

  /** A row's material identity survives a change on the opposite row. A replaced interval
   * has a different object; the solver additionally checks that the interval is still exposed. */
  trackedSurface(row: "upper" | "lower", cell: number, layer: number): SurfaceExposure | undefined {
    const surface = this.surfaces[row].get(cell);
    return surface?.layer === layer ? surface : undefined;
  }
}

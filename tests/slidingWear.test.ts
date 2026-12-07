import { describe, expect, it } from "vitest";
import { advanceWear, extractWearSurface, getWearSnapshot, prepareWearColumns, pullVegetation, type Interval } from "../src/wear/engine";
import { nextGeometricWearRequest, type GeometricRunSettings } from "../src/wear/runControl";
import { DEFAULT_REDUCED_FOOD_MATERIAL } from "../src/wear/reducedFoodMaterial";
import { advanceSlidingBite, advanceSlidingWear, inspectSlidingContactOrientation, loadedSlidingWearState,
  slidingContactForce, SLIDING_DEFLECTION_LIMIT, SLIDING_PRESSURE_LENGTH,
  getBiteContactTracker, DEFAULT_HEAD_ON_RECESSION_FRACTION } from "../src/wear/slidingWear";

function interval(min: number, max: number): Interval {
  return { min, max, initialMin: min, initialMax: max };
}

// Both faces lie on parallel graphs of a constant slope in solver coordinates.
function inclinedRows(slope: number, slidingWear?: boolean, referenceRadius?: number, gap = 1) {
  const grid = { originX: referenceRadius ?? 0, originZ: 0, nx: 5, nz: 3, spacing: 1 };
  const heights = Array.from({ length: grid.nx * grid.nz }, (_, i) => slope * (i % grid.nx));
  return prepareWearColumns(grid,
    { columns: heights.map(h => [interval(h + gap, h + gap + 10)]), openColumns: 0 },
    { columns: heights.map(h => [interval(h - 10, h)]), openColumns: 0 },
    { spacing: grid.spacing, slidingWear }, referenceRadius);
}

describe("optional compliant sliding tooth wear", () => {
  it("passes a reproducible bundle sequence through single and continuous bite requests", () => {
    const snapshot = getWearSnapshot(inclinedRows(1, true));
    const settings: GeometricRunSettings = {jawMotion: "hinge", target: 18, step: .25, share: .5,
      pullTarget: 0, pullStep: 0, slidingBiteTarget: 10, slidingForce: {targetTorque: 160000, contactStiffness: 47.2},
      reducedFood: "bundle", reducedFoodCenter: [4,29,-18], reducedBundleVariation: {enabled: true, seed: 834}};
    const expected = {type: "sliding-bites", reducedFood: "bundle", reducedFoodCenter: [4,29,-18],
      reducedBundleVariation: {enabled: true, seed: 834}};
    expect(nextGeometricWearRequest(snapshot, settings)).toMatchObject({...expected, stopAfter: 1});
    expect(nextGeometricWearRequest(snapshot, settings, true)).toMatchObject({...expected, stopAfter: 10});
    expect(nextGeometricWearRequest(snapshot, {...settings, reducedBundleVariation: undefined})).toMatchObject({
      reducedBundleVariation: {enabled: false, seed: 1}});
    for (const seed of [-1, 1.5, NaN, Infinity, 4294967296])
      expect(nextGeometricWearRequest(snapshot, {...settings, reducedBundleVariation: {enabled: true, seed}})).toBeNull();
  });
  it("carries validated material into individual and continuous bite requests", () => {
    const snapshot = getWearSnapshot(inclinedRows(1, true));
    const reducedFoodMaterial = {...DEFAULT_REDUCED_FOOD_MATERIAL, abrasionCoefficientMm2PerN: 0, friction: .4};
    const settings: GeometricRunSettings = {jawMotion: "hinge", target: 18, step: .25, share: .5,
      pullTarget: 0, pullStep: 0, slidingBiteTarget: 10, slidingForce: {targetTorque: 160000, contactStiffness: 47.2},
      reducedFood: "bundle", reducedFoodMaterial};
    for (const continuous of [false, true]) {
      const request = nextGeometricWearRequest(snapshot, settings, continuous);
      expect(request).toMatchObject({type: "sliding-bites", reducedFoodMaterial});
      if (request?.type !== "sliding-bites") throw Error("Expected a complete bite request");
      expect(request.reducedFoodMaterial).not.toBe(reducedFoodMaterial);
    }
    expect(nextGeometricWearRequest(snapshot, {...settings, reducedFoodMaterial: undefined}))
      .toMatchObject({reducedFoodMaterial: DEFAULT_REDUCED_FOOD_MATERIAL});
    expect(nextGeometricWearRequest(snapshot, {...settings,
      reducedFoodMaterial: {...reducedFoodMaterial, compressionModulusMPa: 0}})).toBeNull();
  });
  it("recedes a cycled face with a square-pressure dose, preserving the reversal force and wear share", () => {
    const options = { headOnWear: { recessionFraction: DEFAULT_HEAD_ON_RECESSION_FRACTION } };
    for (const indentation of [.1, .2]) for (const upperShare of [0, .5, 1]) {
      const state = inclinedRows(0, true);
      const stop = { targetForce: 15 * 1000 * indentation, contactStiffness: 1000 };
      const first = advanceSlidingBite(state, 3, upperShare, stop, options);
      expect(first).toMatchObject({ headOnUpperVolume: 0, headOnLowerVolume: 0, stalled: false });
      const second = advanceSlidingBite(state, 3, upperShare, stop, options);
      const combined = 15 * .1 * options.headOnWear.recessionFraction * (indentation / .1) ** 2;
      expect(second.reversalForce).toBeCloseTo(stop.targetForce, 8);
      expect(second.headOnUpperVolume).toBeCloseTo(upperShare * combined, 13);
      expect(second.headOnLowerVolume).toBeCloseTo((1 - upperShare) * combined, 13);
      expect(state.removedUpperVolume).toBe(second.headOnUpperVolume);
      expect(second.openingLowerVolume).toBe(0);
      const third = advanceSlidingBite(state, 3, upperShare, stop, options);
      expect(third.reversalForce).toBeCloseTo(stop.targetForce, 8);
      expect(third.peakClosure - second.peakClosure).toBeCloseTo(combined / 15, 12);
      expect(third.cumulativeHeadOnUpperVolume).toBeCloseTo(2 * upperShare * combined, 12);
    }
  });

  it("retains incubation through unloaded bites and carries damage only on the surviving material face when its opponent changes", () => {
    const state = inclinedRows(0, true);
    const stop = { targetForce: 1500, contactStiffness: 1000 }, options = { headOnWear: { recessionFraction: .1 } };
    advanceSlidingBite(state, 2, .5, stop, options);
    advanceSlidingBite(state, .5, .5, stop, options);
    expect(advanceSlidingBite(state, 2, .5, stop, options).headOnUpperVolume).toBeGreaterThan(0);
    const one = { originX: 0, originZ: 0, nx: 1, nz: 1, spacing: 1 };
    const flat = (lo: number, hi: number): Interval => ({
      ...interval(lo, hi), initialMinSlope: [0,0], initialMaxSlope: [0,0],
    });
    const layers = prepareWearColumns(one, { columns: [[flat(1, 1.002), flat(1.05, 10)]], openColumns: 0 },
      { columns: [[flat(-10, 0)]], openColumns: 0 }, { spacing: 1, slidingWear: true });
    const small = { targetForce: 100, contactStiffness: 1000 };
    advanceSlidingBite(layers, 2, .5, small, options);
    const through = advanceSlidingBite(layers, 2, .5, small, options);
    expect(through.headOnUpperVolume).toBeCloseTo(.002, 12);
    expect(layers.columns[0].upperStart).toBe(1);
    expect(through.headOnLowerVolume).toBeCloseTo(.005, 12);
    const fresh = advanceSlidingBite(layers, 2, .5, small, options);
    expect(fresh.headOnUpperVolume).toBe(0);
    expect(fresh.headOnLowerVolume).toBeCloseTo(.005, 12);
  });

  it("keeps local damage independent of a remote high-pressure contact and the plotted pressure percentile", () => {
    function isolated(extra: boolean) {
      const grid = { originX: 0, originZ: 0, nx: 3, nz: 1, spacing: 1 };
      const flat = (lo: number, hi: number): Interval => ({
        ...interval(lo, hi), initialMinSlope: [0,0], initialMaxSlope: [0,0],
      });
      return prepareWearColumns(grid, { columns: [[flat(1,10)], [], extra ? [flat(.85,10)] : []], openColumns: 0 },
        { columns: [[flat(-10,0)], [], extra ? [flat(-10,0)] : []], openColumns: 0 }, { spacing: 1, slidingWear: true });
    }
    const alone = isolated(false), together = isolated(true), stop = { targetForce: 9000, contactStiffness: 1000 };
    const run = (s: typeof alone) => advanceSlidingBite(s, 1.12, .5, stop, { headOnWear: { recessionFraction: .1 } });
    run(alone); run(alone); run(together); run(together);
    expect(getBiteContactTracker(together)!.pressureCutoff).toBeGreaterThan(getBiteContactTracker(alone)!.pressureCutoff);
    expect(alone.columns[0].upper[0].min - 1).toBeCloseTo(.5 * .01 * 1.2 ** 2, 12);
    expect(together.columns[0].upper[0].min).toBe(alone.columns[0].upper[0].min);
  });

  it("counts a surviving face once when two opposing layers load it during a single cycle", () => {
    const grid = { originX: 0, originZ: 0, nx: 1, nz: 1, spacing: 1 };
    const cap = (lo: number, hi: number): Interval => ({
      ...interval(lo, hi), initialMinSlope: [.10,0], initialMaxSlope: [.10,0],
    });
    const state = prepareWearColumns(grid, { columns: [[cap(1, 1.004), cap(1.05, 10)]], openColumns: 0 },
      { columns: [[cap(-10, 0)]], openColumns: 0 }, { spacing: 1, slidingWear: true });
    const force = { targetForce: 10000, contactStiffness: 1000 };
    const options = { headOnWear: { referencePressure: 30, recessionFraction: .01 } };
    advanceSlidingBite(state, 1.08, .5, force, options);
    const second = advanceSlidingBite(state, 1.4, .5, force, options);
    const tracker = getBiteContactTracker(state)!, pairs = tracker.loadedPairs;
    expect(pairs.map(p => p.upperIndex)).toEqual([0, 1]);
    const doses = pairs.map(p => (p.pressure / 30) ** 2 * (1 - (p.slip / p.loadedTravel / .25) ** 2));
    const strongest = doses.indexOf(Math.max(...doses));
    const expectedDepth = .5 * .01 * 30 / 1000 * doses[strongest];
    expect(second.headOnLowerVolume).toBeCloseTo(expectedDepth / pairs[strongest].normalTravel, 12);
    expect(tracker.trackedSurface("lower", 0, 0)?.pressureWear).toBeCloseTo(expectedDepth, 12);
    expect(second.headOnUpperVolume).toBe(0); // fresh upper encountered on this cycle
  });

  it("accumulates low-pressure exposure over cycles, freezes damage when disabled and applies changed reference pressure prospectively", () => {
    const state = inclinedRows(0, true);
    const force = { targetForce: 750, contactStiffness: 1000 }; // 50 N/u² per cell
    const options = { headOnWear: { recessionFraction: .1, referencePressure: 100 } };
    for (let i = 0; i < 2; i++) {
      const b = advanceSlidingBite(state, 2, .5, force, options);
      expect(b.stalled).toBe(false);
      expect(b.headOnUpperVolume).toBe(0);
    }
    // Two quarter-doses leave half of incubation. An off cycle and an unloaded
    // cycle with another stiffness do not heal, clear or increment that damage.
    advanceSlidingBite(state, 2, .5, force);
    advanceSlidingBite(state, .5, .5, { ...force, contactStiffness: 500 }, options);
    const b = advanceSlidingBite(state, 2, .5, force, { headOnWear: { recessionFraction: .1, referencePressure: 50 } });
    expect(b.headOnUpperVolume).toBeCloseTo(15 * .5 * .1 * .05 * .5, 12);
  });

  it("uses tangential fraction continuously even when absolute slip exceeds the display cutoff", () => {
    const state = inclinedRows(.12, true), stop = { targetForce: 3000, contactStiffness: 1000 };
    const options = { headOnWear: { recessionFraction: .01 } };
    advanceSlidingBite(state, 2, .5, stop, options);
    const bite = advanceSlidingBite(state, 2, .5, stop, options), tracker = getBiteContactTracker(state)!;
    const p = tracker.loadedPairs[0], weight = 1 - (p.slip / p.loadedTravel / .25) ** 2;
    expect(p.slip).toBeGreaterThan(.025);
    expect(weight).toBeGreaterThan(0);
    expect(tracker.qualifyingPairs.length).toBe(0);
    expect(bite.headOnUpperVolume).toBeCloseTo(15 * .5 * .001 * (p.pressure / 100) ** 2 * weight / p.normalTravel, 11);
  });

  it("keeps oblique sliding intact and diagnostics observational", () => {
    const original = inclinedRows(.8, true), mapped = inclinedRows(.8, true), enabled = inclinedRows(.8, true);
    const stop = { targetForce: 1500, contactStiffness: 1000 };
    for (let bite = 0; bite < 3; bite++) {
      const off = advanceSlidingBite(original, 3, .5, stop);
      expect(advanceSlidingBite(mapped, 3, .5, stop, { trackContacts: true })).toEqual(off);
      const result = advanceSlidingBite(enabled, 3, .5, stop, { headOnWear: { recessionFraction: .1 } });
      expect(result.headOnUpperVolume).toBe(0);
      expect(result.headOnLowerVolume).toBe(0);
      expect(enabled.columns).toEqual(original.columns);
      expect(mapped.columns).toEqual(original.columns);
    }
    expect(getBiteContactTracker(mapped)).toBeDefined();
    expect(getBiteContactTracker(original)).toBeUndefined();
  });

  it("converts head-on normal recession to angular travel at the local hinge radius and excludes unresolved surfaces", () => {
    const grid = { originX: 15, originZ: 0, nx: 1, nz: 1, spacing: 1 }, radius = 10;
    const metric = (grid.originX + .5) / radius;
    const stop = { targetForce: 150, contactStiffness: 1000 }, options = { headOnWear: { recessionFraction: .1 } };
    for (const resolved of [true, false]) {
      const upper = interval(1, 10), lower = interval(-10, 0);
      if (resolved) { upper.initialMinSlope = [0, 0]; lower.initialMaxSlope = [0, 0]; }
      const state = prepareWearColumns(grid, { columns: [[upper]], openColumns: 0 }, { columns: [[lower]], openColumns: 0 },
        { spacing: 1, slidingWear: true }, radius);
      advanceSlidingBite(state, 2, 1, stop, options);
      const second = advanceSlidingBite(state, 2, 1, stop, options);
      const normalDepth = resolved ? .1 * .1 * (stop.targetForce / 100) ** 2 : 0;
      expect(state.columns[0].upper[0].min - 1).toBeCloseTo(normalDepth / metric, 12);
      expect(second.headOnUpperVolume).toBeCloseTo(normalDepth, 12);
      expect(second.stalled).toBe(!resolved);
    }
  });

  it("keeps the default geometric result exact", () => {
    const a = inclinedRows(1), b = inclinedRows(1, false);
    expect(advanceWear(a, 2)).toEqual(advanceWear(b, 2));
    expect(a.columns).toEqual(b.columns);
    expect(a.removedUpperVolume).toBe(7.5);
    expect(loadedSlidingWearState(a)).toBe(a);
  });

  it("allows head-on elastic contact without permanent loss, and stops the entire jaw at the load limit", () => {
    const state = inclinedRows(0, true);
    expect(advanceWear(state, 0.9).contactColumns).toBe(0);
    const s = advanceWear(state, 9);
    expect(s).toMatchObject({ slidingWear: true, slidingLoadLimited: true, slidingLimitReason: "deflection",
      closure: 1 + SLIDING_DEFLECTION_LIMIT, slidingMaxDeflection: SLIDING_DEFLECTION_LIMIT, contactColumns: 15,
      removedUpperVolume: 0, removedLowerVolume: 0 });
    expect(advanceWear(state, 10)).toEqual(s);
    expect(nextGeometricWearRequest(s, { jawMotion: "hinge", target: 9, step: .25, share: .5, pullTarget: 0, pullStep: 0 }, true)).toBeNull();
    const display = loadedSlidingWearState(state);
    for (const c of display.columns) expect(c.upper[0].min - s.closure - c.lower[0].max).toBeCloseTo(0, 12);
    expect(display.columns[0].upper[0].min).toBeCloseTo(1.25);
    expect(state.columns[0].upper[0].min).toBe(1);
    for (const row of ["upper", "lower"] as const) {
      const colors = extractWearSurface(display, row).colors;
      for (let i = 0; i < colors.length; i += 3) expect(colors[i]).toBeLessThan(1);
    }
  });

  it("integrates pressure times tangential travel only after contact and converges independently of display steps", () => {
    const once = inclinedRows(1, true), stepped = inclinedRows(1, true);
    // A 45-degree face sees 1/sqrt(2) of its travel tangent to contact.
    // At fixed incidence the reference-travel indentation starting from zero
    // is (1-exp(-rate*t))/rate and the rest of t is permanent recession.
    const rate = Math.SQRT1_2 / SLIDING_PRESSURE_LENGTH;
    const indentation = -Math.expm1(-rate * 0.8) / rate;
    const expectedPerRow = 0.5 * (0.8 - indentation) * 15;
    const reference = advanceWear(once, 1.8);
    for (const to of [0.37, 1, 1.06, 1.24, 1.275, 1.7, 1.8]) advanceWear(stepped, to);
    expect(reference.slidingLoadLimited).toBe(false);
    for (const row of ["removedUpperVolume", "removedLowerVolume"] as const) {
      expect(reference[row]).toBeCloseTo(expectedPerRow, 12);
      expect(stepped[row]).toBeCloseTo(reference[row], 12);
    }
    expect(reference.slidingMaxDeflection).toBeCloseTo(indentation * Math.SQRT1_2, 12);
    const display = loadedSlidingWearState(once);
    for (const c of display.columns) expect(c.upper[0].min - once.closure - c.lower[0].max).toBeCloseTo(0, 12);
    expect(advanceWear(once, 1.8).removedUpperVolume).toBe(reference.removedUpperVolume);
  });

  it("uses the local hinge radius for both slip and the normal angle, and sector volumes for both rows", () => {
    const R = 10, rows = inclinedRows(0.7, true, R);
    const snapshot = advanceWear(rows, 1.34);
    expect(snapshot.closure).toBe(1.34);
    let expected = 0;
    for (const [i, c] of rows.columns.entries()) {
      const radius = R + i % rows.grid.nx + 0.5, metric = radius / R;
      const tan = 0.7 * metric, sin = tan / Math.hypot(1, tan);
      const rate = metric * sin / SLIDING_PRESSURE_LENGTH;
      const wear = 0.34 + Math.expm1(-rate * 0.34) / rate;
      expect(c.upper[0].min - c.upper[0].initialMin).toBeCloseTo(wear / 2, 12);
      expected += wear / 2 * metric;
    }
    expect(snapshot.removedUpperVolume).toBeCloseTo(expected, 12);
    expect(snapshot.removedLowerVolume).toBeCloseTo(expected, 12);
    for (const c of loadedSlidingWearState(rows).columns)
      expect(c.upper[0].min - rows.closure - c.lower[0].max).toBeCloseTo(0, 12);
  });

  it("preserves 100% upper or lower wear shares with unequal wear resistance", () => {
    for (const share of [0, 1]) {
      const state = inclinedRows(1, true);
      const snapshot = advanceWear(state, 1.6, share);
      expect(share ? snapshot.removedLowerVolume : snapshot.removedUpperVolume).toBe(0);
      expect(share ? snapshot.removedUpperVolume : snapshot.removedLowerVolume).toBeGreaterThan(0);
    }
  });

  it("retains the void behind a layer worn through and releases its elastic compression", () => {
    const grid = { originX: 0, originZ: 0, nx: 4, nz: 1, spacing: 0.1 };
    const heights = [0, 0.1, 0.2, 0.3];
    const state = prepareWearColumns(grid,
      { columns: heights.map(h => [interval(h, h + 0.3), interval(h + 4, h + 5)]), openColumns: 0 },
      { columns: heights.map(h => [interval(h - 10, h)]), openColumns: 0 }, { spacing: grid.spacing, slidingWear: true });
    const snap = advanceWear(state, 2, 1);
    expect(snap).toMatchObject({ closure: 2, slidingLoadLimited: false, slidingMaxDeflection: 0, contactColumns: 0, removedLowerVolume: 0 });
    expect(snap.removedUpperVolume).toBeCloseTo(0.3 * grid.spacing ** 2 * 4, 12);
    for (const col of state.columns) {
      expect(col.upperStart).toBe(1);
      expect(col.upper[1].min).toBe(col.upper[1].initialMin);
    }
  });

  it("cannot close past two thin supports even when their total thickness is below the pressure limit", () => {
    const state = inclinedRows(0, true);
    for (const c of state.columns) {
      c.upper[0] = interval(1, 1.15);
      c.lower[0] = interval(-0.05, 0);
    }
    const snap = advanceWear(state, 3);
    expect(snap.slidingLimitReason).toBe("layer");
    expect(snap.closure).toBeCloseTo(1.2, 12);
    expect(snap.removedUpperVolume + snap.removedLowerVolume).toBe(0);
    const col = loadedSlidingWearState(state).columns[0];
    expect(col.upper[0].min - snap.closure - col.lower[0].max).toBeCloseTo(0, 12);
    expect(col.upper[0].min).toBeCloseTo(col.upper[0].max, 12);
    expect(col.lower[0].min).toBeCloseTo(col.lower[0].max, 12);
  });

  it("rejects incompatible removal rules before changing the solids", () => {
    const state = inclinedRows(1, true), before = getWearSnapshot(state);
    expect(() => pullVegetation(state, 1, { direction: "+x", centerY: 0, thickness: 1, pullPerClosure: 1, abrasionRate: 1 })).toThrow(/vegetation/i);
    expect(getWearSnapshot(state)).toEqual(before);
    state.contactSpread = 0.1;
    expect(() => advanceWear(state, 2)).toThrow(/direct contact/i);
  });
});

describe("repeated sliding bites", () => {
  function narrowContact(upperSlope: number, lowerSlope: number, radius?: number) {
    // The only opposing pair is the central sample. Upper and lower extend
    // to opposite sides of it, so no neighboring midpoint exists in X.
    const grid = { originX: radius ?? 0, originZ: 0, nx: 3, nz: 1, spacing: 1 };
    return prepareWearColumns(grid,
      { columns: [[interval(1 - upperSlope, 11 - upperSlope)], [interval(1, 11)], []], openColumns: 0 },
      { columns: [[], [interval(-10, 0)], [interval(-10 + lowerSlope, lowerSlope)]], openColumns: 0 },
      { spacing: 1, slidingWear: true }, radius);
  }

  it("resolves signed sliding on a single shared sample from the two independently supported faces", () => {
    for (const [upper, lower, expected] of [[.5, 1.5, 1], [-.5, -1.5, -1], [-1.5, 1.5, 0]]) {
      const state = narrowContact(upper, lower);
      const measured = inspectSlidingContactOrientation(state, 1)!;
      expect(measured.x).toMatchObject({ slope: expected, source: "upper grid + lower grid" });
      expect(measured.z.source).toBe("unresolved");
      const result = advanceWear(state, 1.1);
      if (expected !== 0) expect(result.removedUpperVolume).toBeGreaterThan(0);
      else expect(result.removedUpperVolume).toBe(0);
    }
    const hinged = narrowContact(.5, 1.5, 10);
    const metric = 11.5 / 10, rate = metric * metric / (Math.hypot(1, metric) * SLIDING_PRESSURE_LENGTH);
    const snap = advanceWear(hinged, 1.1);
    const wear = .1 + Math.expm1(-rate * .1) / rate;
    expect(snap.removedUpperVolume).toBeCloseTo(.5 * wear * metric, 12);
  });

  it("uses connected diagonals and source triangles without bridging gaps to other layers", () => {
    const grid = { originX: 0, originZ: 0, nx: 3, nz: 3, spacing: 1 };
    const upper: Interval[][] = Array.from({ length: 9 }, () => []);
    const lower: Interval[][] = Array.from({ length: 9 }, () => []);
    // Upper face through center, +Z and +X+Z is y = 1 + 2x + 3z.
    upper[4] = [interval(1, 21)]; upper[7] = [interval(4, 24)]; upper[8] = [interval(6, 26)];
    lower[4] = [{ ...interval(-10, 0), initialMaxSlope: [-1, -2] }];
    // Other occupied columns are disjoint layers; their heights must never
    // be differentiated against the central face.
    upper[5] = [interval(50, 60)]; lower[3] = [interval(-90, -80)];
    const state = prepareWearColumns(grid, { columns: upper, openColumns: 0 }, { columns: lower, openColumns: 0 },
      { spacing: 1, slidingWear: true });
    const direction = inspectSlidingContactOrientation(state, 4)!;
    expect(direction.x).toMatchObject({ slope: .5, source: "upper diagonal + lower source triangle" });
    expect(direction.z).toMatchObject({ slope: .5, source: "upper grid + lower source triangle" });
    // Removing the orthogonal bridge leaves a corner-only diagonal which is
    // unsupported. Only the original lower triangle can supply either slope.
    state.columns[7].upper = [];
    expect(inspectSlidingContactOrientation(state, 4)?.x).toMatchObject({ slope: -1, source: "lower source triangle" });
  });

  it("stops differentiating paired caps when wear removes their material connection", () => {
    for (const axis of ["x", "z"] as const) for (const wornRow of ["upper", "lower"] as const) {
      const grid = { originX: 0, originZ: 0, nx: axis === "x" ? 2 : 1, nz: axis === "z" ? 2 : 1, spacing: 1 };
      const upper = [interval(1, 11), interval(1, wornRow === "upper" ? 3 : 11)]
        .map(cap => [{ ...cap, initialMinSlope: [0, 0] as [number, number] }]);
      const lower = [interval(-10, 0), interval(wornRow === "lower" ? -2 : -10, 0)]
        .map(cap => [{ ...cap, initialMaxSlope: [0, 0] as [number, number] }]);
      const state = prepareWearColumns(grid, { columns: upper, openColumns: 0 }, { columns: lower, openColumns: 0 },
        { spacing: 1, slidingWear: true });
      expect(inspectSlidingContactOrientation(state, 0)?.[axis]).toMatchObject({ slope: 0, source: "paired grid" });

      // The surviving caps are disjoint after recession, even though their
      // original solid intervals still overlap. The height jump is not a slope.
      const cap = state.columns[0][wornRow][0];
      if (wornRow === "upper") cap.min = 9;
      else cap.max = -8;
      expect(inspectSlidingContactOrientation(state, 0)?.[axis]).toMatchObject({
        slope: 0,
        source: wornRow === "upper" ? "upper source triangle + lower grid" : "upper grid + lower source triangle",
      });
    }
  });

  it("wears through the loaded return arc only, and starts the next bite on the relaxed worn caps", () => {
    const state = inclinedRows(1, true);
    const rate = Math.SQRT1_2 / SLIDING_PRESSURE_LENGTH, target = 1.8;
    let gap = 1;
    for (let i = 0; i < 3; i++) {
      const approach = target - gap;
      const elasticAtPeak = -Math.expm1(-rate * approach) / rate;
      const closingWear = approach - elasticAtPeak;
      // On opening, positive load ends at log(1 + k*dPeak)/k. Beyond
      // that event every remaining unit of jaw travel must be wear-free.
      const openingWear = elasticAtPeak - Math.log1p(rate * elasticAtPeak) / rate;
      const bite = advanceSlidingBite(state, target, .5);
      expect(bite.peakClosure).toBe(target);
      expect(bite.peakDeflection).toBeCloseTo(elasticAtPeak * Math.SQRT1_2, 12);
      expect(bite.stalled).toBe(false);
      expect(bite.contactLimited).toBe(false);
      for (const key of ["closingUpperVolume", "closingLowerVolume"] as const)
        expect(bite[key]).toBeCloseTo(closingWear * 15 / 2, 12);
      for (const key of ["openingUpperVolume", "openingLowerVolume"] as const)
        expect(bite[key]).toBeCloseTo(openingWear * 15 / 2, 12);
      gap += closingWear + openingWear;
      const snapshot = getWearSnapshot(state);
      expect(snapshot).toMatchObject({ closure: 0, slidingLoadLimited: false, slidingMaxDeflection: 0, contactColumns: 0 });
      expect(snapshot.removedUpperVolume + snapshot.removedLowerVolume).toBeCloseTo((gap - 1) * 15, 12);
    }
  });

  it("lets later loaded bites reach farther as sliding removes the limiting contact", () => {
    const state = inclinedRows(.15, true);
    const first = advanceSlidingBite(state, 3, .5);
    const second = advanceSlidingBite(state, 3, .5);
    expect(first.limitReason).toBe("deflection");
    expect(second.peakClosure).toBeGreaterThan(first.peakClosure);
    expect(second.peakClosure).toBeLessThan(3);
    expect(second.openingUpperVolume).toBeGreaterThan(0);
    let last = second;
    for (let i = 0; i < 200; i++) last = advanceSlidingBite(state, 3, .5);
    expect(last.peakClosure).toBe(3);
    expect(last.contactLimited).toBe(false);
    expect(last.stalled).toBe(false);
    expect(state.removedUpperVolume).toBeCloseTo(state.removedLowerVolume, 10);
    expect(state.removedUpperVolume + state.removedLowerVolume).toBeLessThan(2 * 15);
  });

  it("stalls at a head-on contact or when the target falls before first touch", () => {
    const state = inclinedRows(0, true), original = structuredClone(state.columns);
    const free = advanceSlidingBite(state, .5, .5);
    expect(free).toMatchObject({ stalled: true, contactLimited: false, peakClosure: .5 });
    const headOn = advanceSlidingBite(state, 3, .5);
    expect(headOn).toMatchObject({ stalled: true, peakClosure: 1.5, limitReason: "deflection",
      closingUpperVolume: 0, closingLowerVolume: 0, openingUpperVolume: 0, openingLowerVolume: 0 });
    expect(state.columns).toEqual(original);
  });

  it("keeps cycling when the peak pose repeats but unloading still wears a thin contact", () => {
    const spacing = .05, grid = { originX: 0, originZ: 0, nx: 3, nz: 1, spacing };
    const heights = [0, .025, .05];
    const state = prepareWearColumns(grid,
      { columns: heights.map(h => [interval(h, h + .2)]), openColumns: 0 },
      { columns: heights.map(h => [interval(h - .2, h)]), openColumns: 0 }, { spacing, slidingWear: true });
    const first = advanceSlidingBite(state, 1, .5), second = advanceSlidingBite(state, 1, .5);
    expect(first.limitReason).toBe("layer");
    expect(second.peakClosure).toBeCloseTo(first.peakClosure, 12);
    expect(second.openingUpperVolume).toBeGreaterThan(0);
    expect(second.stalled).toBe(false);
  });

  it("handles a layer consumed on opening and leaves the gap behind it empty", () => {
    const spacing = .01, grid = { originX: 0, originZ: 0, nx: 4, nz: 1, spacing };
    const heights = [0, .01, .02, .03], capacity = .04;
    const state = prepareWearColumns(grid,
      { columns: heights.map(h => [interval(h, h + capacity), interval(h + 1, h + 2)]), openColumns: 0 },
      { columns: heights.map(h => [interval(h - 5, h)]), openColumns: 0 }, { spacing, slidingWear: true });
    const bite = advanceSlidingBite(state, .16, 1);
    expect(bite.closingUpperVolume).toBeGreaterThan(0);
    expect(bite.openingUpperVolume).toBeGreaterThan(0);
    expect(bite.closingUpperVolume + bite.openingUpperVolume).toBeCloseTo(4 * capacity * spacing ** 2, 13);
    expect(bite.closingLowerVolume + bite.openingLowerVolume).toBe(0);
    for (const col of state.columns) {
      expect(col.upperStart).toBe(1);
      expect(col.upper[1].min).toBe(col.upper[1].initialMin);
    }
    expect(advanceSlidingBite(state, .16, 1).stalled).toBe(true);
  });

  it("uses the actual hinge radius during the return stroke too", () => {
    const state = inclinedRows(.7, true, 10);
    const bite = advanceSlidingBite(state, 1.34, .5);
    let opening = 0;
    for (const [i, c] of state.columns.entries()) {
      const metric = (10 + i % state.grid.nx + .5) / 10;
      const tan = .7 * metric, rate = metric * tan / Math.hypot(1, tan) / SLIDING_PRESSURE_LENGTH;
      const deflection = -Math.expm1(-rate * .34) / rate;
      const wear = deflection - Math.log1p(rate * deflection) / rate;
      expect(c.upper[0].min - c.upper[0].initialMin).toBeCloseTo((.34 - deflection + wear) / 2, 12);
      opening += wear * metric / 2;
    }
    expect(bite.openingUpperVolume).toBeCloseTo(opening, 12);
    expect(bite.openingLowerVolume).toBeCloseTo(opening, 12);
  });

  it("rejects unsupported or partially closed setups before changing their state", () => {
    const ordinary = inclinedRows(1);
    expect(() => advanceSlidingBite(ordinary, 2, .5)).toThrow(/sliding wear enabled/);
    const state = inclinedRows(1, true);
    expect(() => advanceSlidingBite(state, 0, .5)).toThrow(/positive finite/);
    expect(() => advanceSlidingBite(state, 2, NaN)).toThrow(/wear share/);
    advanceWear(state, 1.25);
    const loaded = structuredClone(state);
    expect(() => advanceSlidingBite(state, 2, .5)).toThrow(/prepared open pose/);
    expect(state).toEqual(loaded);
  });
});

describe("whole-row force-controlled sliding bites", () => {
  function isolatedPatches(gaps: number[], rates: number[], spacing = 1) {
    const grid = { originX: 0, originZ: 0, nx: 2 * gaps.length - 1, nz: 1, spacing };
    const upper: Interval[][] = Array.from({ length: grid.nx }, () => []);
    const lower: Interval[][] = Array.from({ length: grid.nx }, () => []);
    gaps.forEach((gap, i) => {
      const sin = rates[i] * SLIDING_PRESSURE_LENGTH, tilt = sin / Math.sqrt(1 - sin ** 2);
      upper[2 * i] = [{ ...interval(gap, gap + 20), initialMinSlope: [tilt, 0] }];
      lower[2 * i] = [{ ...interval(-20, 0), initialMaxSlope: [tilt, 0] }];
    });
    return prepareWearColumns(grid, { columns: upper, openColumns: 0 }, { columns: lower, openColumns: 0 },
      { spacing, slidingWear: true });
  }

  it("sums each opposing patch once as new teeth engage and replaces the old local deflection cutoff", () => {
    const state = isolatedPatches([1, 1.4, 3], [0, 0, 0], 2);
    const stop = { targetForce: 400, contactStiffness: 100 };
    // Two 4-unit² patches are compressed by .7 and .3 at reversal.
    const bite = advanceSlidingBite(state, 18, .5, stop);
    expect(bite).toMatchObject({ limitReason: "force", contactLimited: true, stalled: true });
    expect(bite.limitCell).toBeUndefined();
    expect(bite.peakClosure).toBeCloseTo(1.7, 11);
    expect(bite.peakDeflection).toBeCloseTo(.7, 11);
    expect(bite.reversalForce).toBeCloseTo(400, 9);
    expect(slidingContactForce(state, stop.contactStiffness)).toBe(0);
  });

  it("applies the same pressure and sliding wear law up to the force event on every bite", () => {
    const state = inclinedRows(1, true), k = 100, rate = Math.SQRT1_2 / SLIDING_PRESSURE_LENGTH;
    const elapsed = .4, depth = -Math.expm1(-rate * elapsed) / rate;
    const desired = k * 15 * depth, closeWear = elapsed - depth;
    const openWear = depth - Math.log1p(rate * depth) / rate;
    let gap = 1;
    for (let i = 0; i < 4; ++i) {
      const bite = advanceSlidingBite(state, 18, .5, { targetForce: desired, contactStiffness: k });
      expect(bite.limitReason).toBe("force");
      expect(bite.peakClosure).toBeCloseTo(gap + elapsed, 10);
      expect(bite.closingUpperVolume + bite.closingLowerVolume).toBeCloseTo(15 * closeWear, 10);
      expect(bite.openingUpperVolume + bite.openingLowerVolume).toBeCloseTo(15 * openWear, 10);
      expect(bite.reversalForce).toBeCloseTo(desired, 8);
      gap += closeWear + openWear;
    }
  });

  it("weights each hinged patch by its own radius and integrates normal pressure over its tilted surface", () => {
    const state = inclinedRows(.7, true, 10), k = 70, duration = .34;
    let expected = 0;
    for (let i = 0; i < state.columns.length; i++) {
      const metric = (10 + (i % 5) + .5) / 10, tangent = metric * .7;
      const cos = 1 / Math.hypot(1, tangent), rate = metric * tangent * cos / SLIDING_PRESSURE_LENGTH;
      const normalDepth = metric * cos * -Math.expm1(-rate * duration) / rate;
      expected += k * normalDepth / cos;
    }
    const atStop = advanceSlidingWear(state, 18, .5, { targetForce: expected, contactStiffness: k });
    expect(state.closure).toBeCloseTo(1 + duration, 10);
    expect(atStop).toBeCloseTo(expected, 8);
    expect(slidingContactForce(state, k)).toBeCloseTo(expected, 8);
  });

  it("stops on the sum of local hinge moments for oblique contacts at different radii", () => {
    const R = 10, duration = .34, k = 70;
    const state = Object.assign(inclinedRows(.7, true, R), { hinge: { referenceRadius: R } });
    let force = 0, torque = 0;
    for (const [cell, column] of state.columns.entries()) {
      const radius = R + cell % 5 + .5, metric = radius / R;
      // Include both radial and Z tilt, so the pressure normal also has an axial component.
      const transverseHeight = .4 * Math.floor(cell / 5);
      for (const cap of [...column.upper, ...column.lower]) {
        cap.min += transverseHeight; cap.initialMin += transverseHeight;
        cap.max += transverseHeight; cap.initialMax += transverseHeight;
      }
      const tangent = metric * Math.hypot(.7, .4), cos = 1 / Math.hypot(1, tangent);
      const rate = metric * tangent * cos / SLIDING_PRESSURE_LENGTH;
      const normalDepth = metric * cos * -Math.expm1(-rate * duration) / rate;
      const normalForce = k * normalDepth / cos; // projected cell area = 1
      force += normalForce;
      torque += radius * cos * normalForce;
    }
    const other = structuredClone(state);
    for (const stop of [{ targetTorque: torque, contactStiffness: k }, { targetForce: force, contactStiffness: k }]) {
      const bite = advanceSlidingBite(stop.targetTorque ? state : other, 18, .5, stop, { trackContacts: true });
      expect(bite.limitReason).toBe(stop.targetTorque ? "torque" : "force");
      expect(bite.peakClosure).toBeCloseTo(1 + duration, 10);
      expect(bite.reversalForce).toBeCloseTo(force, 8);
      expect(bite.reversalTorque).toBeCloseTo(torque, 7);
      expect(bite.openingUpperVolume).toBeGreaterThan(0);
    }
  });

  it("keeps torque independent of the closure cap, reports unloaded reactions, and accumulates mapped pressure damage", () => {
    const R = 10, state = Object.assign(inclinedRows(0, true, R), { hinge: { referenceRadius: R } });
    const k = 1000, stop = { targetTorque: 1e6, contactStiffness: k };
    const options = { headOnWear: { recessionFraction: .01 }, trackContacts: true };
    const free = advanceSlidingBite(state, .8, .5, stop, options);
    expect(free).toMatchObject({ reversalForce: 0, reversalTorque: 0, peakClosure: .8, contactLimited: false });
    const radii = [10.5, 11.5, 12.5, 13.5, 14.5];
    const torque = 3 * k * .1 / R * radii.reduce((a, r) => a + r * r, 0);
    const force = 3 * k * .1 / R * radii.reduce((a, r) => a + r, 0);
    const capped = advanceSlidingBite(state, 1.1, .5, stop, options);
    expect(capped).toMatchObject({ peakClosure: 1.1, contactLimited: false });
    expect(capped.reversalForce).toBeCloseTo(force, 9);
    expect(capped.reversalTorque).toBeCloseTo(torque, 7);
    const limited = advanceSlidingBite(state, 18, .5, { ...stop, targetTorque: torque }, options);
    expect(limited).toMatchObject({ limitReason: "torque", contactLimited: true });
    expect(limited.reversalForce).toBeCloseTo(force, 9);
    expect(limited.headOnUpperVolume).toBeGreaterThan(0);
    expect(limited.headOnLowerVolume).toBeCloseTo(limited.headOnUpperVolume!, 10);
    expect(getBiteContactTracker(state)!.loadedPairs.length).toBe(15);
  });

  it("rejects torque on a translating row and rejects invalid or ambiguous targets before changing the jaw", () => {
    const state = inclinedRows(0, true), before = structuredClone(state);
    expect(() => advanceSlidingBite(state, 18, .5, { targetTorque: 100, contactStiffness: 10 })).toThrow(/hinge/i);
    for (const targetTorque of [0, NaN, Infinity]) {
      expect(() => advanceSlidingBite(state, 18, .5, { targetTorque, contactStiffness: 10 })).toThrow(/torque/i);
    }
    // Worker messages and imported JSON can carry mutually exclusive fields.
    const ambiguous = JSON.parse('{"targetForce":1,"targetTorque":1,"contactStiffness":1}');
    expect(() => advanceSlidingBite(state, 18, .5, ambiguous)).toThrow(/one/i);
    expect(state).toEqual(before);
  });

  it("finds an interior force maximum even when both endpoints are below target", () => {
    const state = isolatedPatches([2, .6], [3.5, 1]);
    // Begin a closing increment with a loaded patch whose new local orientation
    // relieves compression faster than the jaw advances, just as another engages.
    state.closure = 2;
    const load = (dt: number) => -Math.expm1(-3.5 * dt) / 3.5 + 1 + .4 * Math.exp(-dt);
    const target = 1.46, timeOfMaximum = Math.log(1 / .4) / 2.5;
    expect(load(0)).toBeLessThan(target);
    expect(load(2)).toBeLessThan(target);
    expect(load(timeOfMaximum)).toBeGreaterThan(target);
    advanceSlidingWear(state, 4, .5, { targetForce: target, contactStiffness: 1 });
    expect(state.slidingLimitReason).toBe("force");
    expect(state.closure - 2).toBeLessThan(timeOfMaximum);
    expect(load(state.closure - 2)).toBeCloseTo(target, 10);
  });

  it("finds the first interior torque crossing when a loaded contact unloads as another engages", () => {
    const R = 10, rates = [3.5, 1], gaps = [2, .6];
    const cos = rates.map(rate => Math.sqrt(1 - (rate * SLIDING_PRESSURE_LENGTH) ** 2));
    const tilts = rates.map((rate, i) => rate * SLIDING_PRESSURE_LENGTH / cos[i]);
    const upper = gaps.map((gap, i) => [{ ...interval(gap, gap + 20), initialMinSlope: [tilts[i], 0] as [number, number] }]);
    const lower = gaps.map((_, i) => [{ ...interval(-20, 0), initialMaxSlope: [tilts[i], 0] as [number, number] }]);
    // Isolate the two patches along Z. Both are exactly radius R from the hinge.
    const state = Object.assign(prepareWearColumns({ originX: R - .5, originZ: 0, nx: 1, nz: 3, spacing: 1 },
      { columns: [upper[0], [], upper[1]], openColumns: 0 }, { columns: [lower[0], [], lower[1]], openColumns: 0 },
      { spacing: 1, slidingWear: true }, R), { hinge: { referenceRadius: R } });
    state.closure = 2;
    const torque = (t: number) => R * (cos[0] * -Math.expm1(-3.5 * t) / 3.5 + cos[1] * (1 + .4 * Math.exp(-t)));
    const peakTime = Math.log(cos[0] / (.4 * cos[1])) / 2.5;
    const target = (torque(0) + torque(peakTime)) / 2;
    expect(torque(2)).toBeLessThan(target);
    advanceSlidingWear(state, 4, .5, { targetTorque: target, contactStiffness: 1 });
    expect(state.slidingLimitReason).toBe("torque");
    expect(state.closure - 2).toBeLessThan(peakTime);
    expect(torque(state.closure - 2)).toBeCloseTo(target, 9);
  });

  it("reports the actual force when closure or a thin support ends the bite first", () => {
    const stop = { targetForce: 1e6, contactStiffness: 100 };
    const state = inclinedRows(0, true, undefined, 17);
    const bite = advanceSlidingBite(state, 18, .5, stop);
    expect(bite).toMatchObject({ peakClosure: 18, contactLimited: false, reversalForce: 1500 });
    const thin = inclinedRows(0, true);
    for (const c of thin.columns) { c.upper[0] = interval(1, 1.15); c.lower[0] = interval(-.05, 0); }
    const supported = advanceSlidingBite(thin, 18, .5, stop);
    expect(supported.limitReason).toBe("layer");
    expect(supported.peakClosure).toBeCloseTo(1.2, 12);
    expect(supported.reversalForce).toBeCloseTo(300, 10);
    const free = advanceSlidingBite(state, 10, .5, stop);
    expect(free).toMatchObject({ peakClosure: 10, reversalForce: 0, contactLimited: false });
  });

  it("releases the load of an exhausted layer before seeking the force target farther along the stroke", () => {
    // At .4 loaded travel the thin upper is entirely gone. Its maximum
    // normal force at k=100 is 27.53 N; extrapolating its spring across the
    // empty space would incorrectly report a 30 N bite.
    const state = isolatedPatches([1], [2]);
    const capacity = .4 + Math.expm1(-.8) / 2, upper = state.columns[0].upper[0];
    upper.max = upper.initialMax = upper.min + capacity;
    const bite = advanceSlidingBite(state, 18, 1, { targetForce: 30, contactStiffness: 100 });
    expect(bite).toMatchObject({ peakClosure: 18, reversalForce: 0, contactLimited: false });
    expect(bite.closingUpperVolume).toBeCloseTo(capacity, 12);
    expect(state.columns[0].upperStart).toBe(1);
  });

  it("rejects invalid force or stiffness before moving the jaw or changing material", () => {
    const state = inclinedRows(1, true), before = structuredClone(state);
    for (const [targetForce, contactStiffness] of [[0, 1], [100, 0], [NaN, 1], [1, Infinity], [1e308, 1e-308]]) {
      expect(() => advanceSlidingBite(state, 18, .5, { targetForce, contactStiffness })).toThrow(/force|stiffness/i);
      expect(state).toEqual(before);
    }
  });
});

import { describe, expect, it } from "vitest";
import { BiteContactTracker } from "../src/wear/contactDiagnostics";
import { buildContactMap } from "../src/wear/contactMap";
import { extractWearSurface, prepareWearColumns, type Interval } from "../src/wear/engine";
import { hingeWorldGeometry, type HingeWearState } from "../src/wear/hingeClosure";
import { advanceSlidingBite, getBiteContactTracker } from "../src/wear/slidingWear";

const interval = (min: number, max: number): Interval => ({ min, max, initialMin: min, initialMax: max });
function plane(slope = 0) {
  const grid = { originX: 12, originZ: 0, spacing: 1, nx: 3, nz: 3 };
  const heights = Array.from({ length: 9 }, (_, i) => (i % 3) * slope);
  return prepareWearColumns(grid, { columns: heights.map(y => [interval(y + 1, y + 8)]), openColumns: 0 },
    { columns: heights.map(y => [interval(y - 8, y)]), openColumns: 0 }, { slidingWear: true, spacing: 1 });
}

describe("loaded contact maps", () => {
  it("measures both loaded strokes, excludes free motion and leaves wear unchanged when only inspecting", () => {
    const a = plane(.2), b = plane(.2);
    const stop = { targetForce: 180, contactStiffness: 1000 };
    const baseline = advanceSlidingBite(a, 5, .5, stop);
    const observed = advanceSlidingBite(b, 5, .5, stop, { trackContacts: true });
    expect(baseline.peakClosure).toBe(observed.peakClosure);
    expect(a.columns).toEqual(b.columns);
    const tracker = getBiteContactTracker(b)!;
    const map = buildContactMap(b, tracker, 1);
    const indentationAtReversal = .02, cosine = 1 / Math.hypot(1, .2), sine = .2 * cosine;
    const rate = sine / .25;
    const loadedClose = -Math.log1p(-indentationAtReversal * rate) / rate;
    const loadedOpen = Math.log1p(indentationAtReversal * rate) / rate;
    expect(map.upper.pressure).toHaveLength(9);
    expect(map.upper.pressure[4]).toBeCloseTo(1000 * indentationAtReversal * cosine, 5);
    expect(map.upper.slip[4]).toBeCloseTo((loadedClose + loadedOpen) * sine, 7);
    expect(map.lower.slip).toEqual(map.upper.slip);
  });

  it("maps actual upper and lower pressure-wear depths independently of their shared contact pressure", () => {
    const state = plane(), stop = { targetForce: 180, contactStiffness: 1000 };
    const options = { trackContacts: true, headOnWear: { recessionFraction: .01, referencePressure: 15 } };
    for (let i = 0; i < 3; i++) advanceSlidingBite(state, 3, .25, stop, options);
    const result = advanceSlidingBite(state, 3, .25, stop, options);
    const map = buildContactMap(state, getBiteContactTracker(state)!, 4);
    expect(map.upper.pressure).toEqual(map.lower.pressure);
    expect(map.upper.pressureWear[4]).toBeGreaterThan(0);
    expect(map.lower.pressureWear[4] / map.upper.pressureWear[4]).toBeCloseTo(3, 5);
    // Unit-area flat patches allow normal depth to be summed directly as volume.
    expect(map.upper.pressureWear.reduce((a, b) => a + b)).toBeCloseTo(result.headOnUpperVolume!, 8);
    expect(map.lower.pressureWear.reduce((a, b) => a + b)).toBeCloseTo(result.headOnLowerVolume!, 8);
    advanceSlidingBite(state, 3, .25, stop, { trackContacts: true });
    expect(buildContactMap(state, getBiteContactTracker(state)!, 5).upper.pressureWear.every(v => v === 0)).toBe(true);
  });

  it("tests peak pressure and both sliding gates on the same pair within one bite", () => {
    const t = new BiteContactTracker();
    t.beginBite();
    // With 20 distinct loaded pairs, pressure 18 is the inclusive 90th percentile.
    for (let cell = 0; cell < 20; cell++) t.record(cell, 0, 0, cell + 1,
      cell === 18 ? .02 : 0, cell === 18 ? .03 : 1, cell === 19, 1);
    t.record(17, 0, 0, 2, .015, .05, false, .9);
    t.record(17, 0, 0, 3, .005, .03, false, .9);
    t.finishBite(1);
    expect(t.pressureCutoff).toBe(18);
    expect(t.loadedPairs).toHaveLength(20);
    expect(t.loadedPairs[0].pressure).toBe(1);
    expect(t.qualifyingPairs.map(p => p.cell)).toEqual([17]);
    expect(t.qualifyingPairs[0]).toMatchObject({ slip: .02, pressure: 18, normalTravel: 1, consecutiveHeadOn: 1 });
    t.beginBite();
    t.record(17, 0, 0, 2, .016, 1, false, 1);
    t.record(17, 0, 0, 2, .016, 1, false, 1);
    t.finishBite(1);
    expect(t.qualifyingPairs).toHaveLength(0);
    t.beginBite();
    t.record(17, 0, 0, 2, 0, 1, false, 1);
    t.finishBite(1);
    expect(t.qualifyingPairs[0]).toMatchObject({ repeats: 2, consecutiveHeadOn: 1 });
  });

  it("retains only exposed material, counts a patch once per bite and restarts a new pair's streak", () => {
    const t = new BiteContactTracker(), state = plane();
    // Lower layer 1 is exhausted on the second bite; upper layer 0 outlives both partners.
    state.columns[0].lower.push(interval(.1, .2));
    state.columns[0].lowerEnd = 1;
    let firstUpper: ReturnType<BiteContactTracker["trackedSurface"]>;
    let firstLower: ReturnType<BiteContactTracker["trackedSurface"]>;
    for (let bite = 1; bite <= 2; bite++) {
      t.beginBite();
      t.record(0, 0, 1, .1, .005, .1, false, 1);
      if (bite === 2) t.record(0, 0, 0, .1, .01, .1, false, 1);
      t.finishBite(100);
      if (bite === 1) {
        firstUpper = t.trackedSurface("upper", 0, 0);
        firstLower = t.trackedSurface("lower", 0, 1);
        firstUpper!.pressureWear = .009;
        expect(buildContactMap(state, t, 1).upper.pressureWear[0]).toBeCloseTo(.009);
      }
    }
    expect(t.qualifyingPairs.map(p => p.consecutiveHeadOn)).toEqual([2, 1]);
    expect(t.trackedSurface("upper", 0, 0)).toBe(firstUpper);
    expect(t.trackedSurface("lower", 0, 0)).not.toBe(firstLower);
    expect(t.trackedSurface("lower", 0, 1)).toBeUndefined();
    state.columns[0].lowerEnd = 0;
    let map = buildContactMap(state, t, 2);
    expect([...map.upper.repeats]).toEqual([2]);
    expect([...map.lower.repeats]).toEqual([1]);
    expect(map.lower.slip[0]).toBeCloseTo(.01);
    expect(map.upper.pressureWear[0]).toBe(0);
    t.trackedSurface("lower", 0, 0)!.pressureWear = .01;
    state.columns[0].upperStart++;
    t.beginBite();
    t.finishBite(100);
    map = buildContactMap(state, t, 3);
    expect(map.upper.pressure).toHaveLength(0);
    expect([...map.lower.pressure]).toEqual([0]);
    expect([...map.lower.pressureWear]).toEqual([0]);
    expect([...map.lower.repeats]).toEqual([1]);
  });

  it("places the four corners against the meshed hinge cap for either row after seating", () => {
    const t = new BiteContactTracker();
    t.beginBite(); t.record(4, 0, 0, .1, 0, .1, false, 1); t.finishBite(100);
    const state: HingeWearState = { ...plane(.2), initialOpening: -.8, hinge: {
      origin: [-12, -2, 0], rearPoint: [0, 0, 0], referenceRadius: 12, offset: -2, distance: 12,
    } };
    const map = buildContactMap(state, t, 1);
    for (const row of ["upper", "lower"] as const) {
      const { positions, normals } = hingeWorldGeometry(state, extractWearSurface(state, row), row);
      const p = map[row].corners;
      for (let corner = 0; corner < p.length; corner += 3) {
        let shortest = Infinity;
        for (let i = 0; i < positions.length; i += 3) {
          const distance = Math.hypot(...[0, 1, 2].map(k => p[corner + k] - positions[i + k] - .016 * normals[i + k]));
          shortest = Math.min(shortest, distance);
        }
        expect(shortest).toBeLessThan(2e-6);
      }
    }
  });
});

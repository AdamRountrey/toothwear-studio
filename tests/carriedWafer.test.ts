import { describe, expect, it } from "vitest";
import { prepareWearColumns, type Interval } from "../src/wear/engine";
import { FoodWaferBite, DEFAULT_FOOD_WAFER, sampleFoodWaferPreview } from "../src/wear/foodWafer";
import type { HingeWearState } from "../src/wear/hingeClosure";
import { advanceSlidingBite } from "../src/wear/slidingWear";

const food = { ...DEFAULT_FOOD_WAFER, motion: "lower-carried" as const, bridgeSpan: 0, abrasionCoefficient: .01 };
const R = 100;
function cap(a: number, b: number): Interval {
  return { min: a, max: b, initialMin: a, initialMax: b };
}
function setup(upper: (number | null)[], lower: (number | null)[], nx = 1, r = R, pad = 0): HingeWearState {
  const grid = { originX: r - .5 - pad, originZ: -pad, spacing: 1, nx, nz: upper.length / nx };
  const make = (values: typeof upper, onUpper: boolean) => ({
    openColumns: 0,
    columns: values.map(y => y === null ? [] : [onUpper ? cap(y, y + 15) : cap(y - 15, y)]),
  });
  return Object.assign(prepareWearColumns(grid, make(upper, true), make(lower, false), { spacing: 1, slidingWear: true }, r),
    { hinge: { origin: [0, 0, 0], referenceRadius: r, distance: r, offset: 0, rearPoint: [r, 0, 0] } }) as HingeWearState;
}
describe("food carried into a stationary upper row", () => {
  it("integrates pressure times routed physical slip and bears the return force on the lower", () => {
    const n = 7, lower = Array.from({ length: n }, (_, z) => z), state = setup(lower.map(z => z + 2), lower);
    const result = advanceSlidingBite(state, .5, .5, { targetTorque: 1e6, contactStiffness: 4 },
      { foodWafer: food, captureWaferPreview: true });
    const sites = sampleFoodWaferPreview(result.waferPreview!, .5);
    // On a 45° facet half the axial displacement goes into compression.
    // Peak pressure is 0.4 × 0.25 MPa. Sliding distance is sqrt(2) × 0.25.
    // The integrated load on loading + elastic unloading is p_peak × slip.
    expect(sites[2].upperSlipMm).toBeCloseTo(Math.SQRT2 * .25, 12);
    expect(sites[2].pressure).toBeCloseTo(.1, 12);
    expect(sites[2].lowerSlipMm).toBe(0);
    expect(result.waferUpperVolume).toBeCloseTo((n - 1) * food.abrasionCoefficient * .1 * .25 * Math.SQRT2, 11);
    expect(result.waferLowerVolume).toBe(0);
    expect(result.waferReversalTorque).toBeCloseTo(R * ((n - 1) * .1 + .2), 10);
  });
  it("lifts the sheet until engagement, transfers grip at yield and keeps torn sites released on reopening", () => {
    const lower = [0, 1, 2, 3, 4, 5, 6], state = setup(lower.map(z => z + 3), lower);
    const bite = new FoodWaferBite(state, 8, food, 4, true);
    const preview = bite.preview(6), i = 3;
    const first = sampleFoodWaferPreview(preview, 0)[i], carried = sampleFoodWaferPreview(preview, .8)[i];
    expect(carried.status).toBe("carried");
    expect(carried.top[1]).toBeGreaterThan(first.top[1]);
    const before = sampleFoodWaferPreview(preview, 2)[i], after = sampleFoodWaferPreview(preview, 4)[i];
    expect(before.upperSlipMm).toBeGreaterThan(0);
    expect(before.lowerSlipMm).toBe(0);
    expect(after.lowerSlipMm).toBeGreaterThan(0);
    expect(after.status).toBe("loaded");
    const torn = sampleFoodWaferPreview(preview, 6)[i], reopen = sampleFoodWaferPreview(preview, 1, "opening")[i];
    expect(torn.status).toBe("torn");
    expect(reopen).toEqual(torn);
    const free = bite.preview(.5);
    expect(sampleFoodWaferPreview(free, .25, "opening")[i]).toEqual(sampleFoodWaferPreview(free, .25)[i]);
  });
  it("a laterally supported patch can engage an upper face in a column with no lower tooth", () => {
    const make = () => setup([null, 2, 30], [0, null, -8]);
    const pressure = (span: number) => {
      const bite = new FoodWaferBite(make(), 3, { ...food, bridgeSpan: span, abrasionCoefficient: 0 }, 4, true);
      return Math.max(0, ...sampleFoodWaferPreview(bite.preview(3), 2).map(site => site.pressure));
    };
    expect(pressure(0)).toBe(0);
    expect(pressure(4)).toBeGreaterThan(0);
  });
  it("preserves the carried dose on moving the same sampled surfaces to padded grid indices", () => {
    function run(pad: number) {
      const nx = 3 + pad, nz = 7 + pad, upper = Array<number | null>(nx * nz).fill(null), lower = upper.slice();
      for (let z = 0; z < 7; z++) for (let x = 0; x < 3; x++) {
        const i = (z + pad) * nx + x + pad;
        upper[i] = 2 + z + x * .45;
        lower[i] = z + x * .45;
      }
      const state = setup(upper, lower, nx, R, pad);
      const result = advanceSlidingBite(state, .9, .5, { targetTorque: 1e6, contactStiffness: 4 },
        { foodWafer: { ...food, bridgeSpan: 3, abrasionCoefficient: .05 } });
      return {
        loss: result.waferUpperVolume,
        other: result.waferLowerVolume,
        closure: result.peakClosure,
        heights: state.columns.flatMap(col => col.upper.map(s => s.min)),
      };
    }
    expect(run(2)).toEqual(run(0));
  });
  it("matches route slip on equal inclines along a grid axis or diagonal", () => {
    const n = 5, r = 1e7;
    function sample(angle: number) {
      const lower = Array.from({ length: n * n }, (_, i) => (i % n) * Math.cos(angle) + Math.floor(i / n) * Math.sin(angle));
      const bite = new FoodWaferBite(setup(lower.map(y => y + 2), lower, n, r), 1, food, 4, true);
      return sampleFoodWaferPreview(bite.preview(.5), .5)[12].upperSlipMm;
    }
    expect(sample(Math.PI / 4)).toBeCloseTo(sample(0), 6);
  });
  it("limits a severe pulse to the original surface even if a second layer sits behind a void", () => {
    const lower = [0, .02, .04, .06, .08], state = setup(lower.map(y => y + 2), lower);
    for (const col of state.columns) {
      const y = col.upper[0].min;
      col.upper = [cap(y, y + .05), cap(y + 3, y + 5)];
    }
    advanceSlidingBite(state, .5, .5, { targetTorque: 1e6, contactStiffness: 4 },
      { foodWafer: { ...food, abrasionCoefficient: 250 } });
    expect(state.columns[2].upperStart).toBe(1);
    expect(state.columns[2].upper[1].min).toBe(state.columns[2].upper[1].initialMin);
  });
  it("shows carried food on a stroke too short to touch any upper and returns it to its original pose", () => {
    const state = setup([12, 14, 16], [0, 2, 4]);
    const bite = new FoodWaferBite(state, 1, { ...food, abrasionCoefficient: 0 }, 4, true), preview = bite.preview(1);
    const open = sampleFoodWaferPreview(preview, 0), raised = sampleFoodWaferPreview(preview, 1), closed = sampleFoodWaferPreview(preview, 0, "opening");
    expect(open.length).toBeGreaterThan(0);
    expect(raised.every(site => site.status === "carried" && site.pressure === 0 && site.upperSlipMm === 0)).toBe(true);
    expect(raised[0].bottom[1]).toBeGreaterThan(open[0].bottom[1]);
    expect(closed).toEqual(open);
  });
});

import { Box3, Matrix4, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { createCrownRows, makeCrownMatrices, type Vec3 } from "../src/wear/crownRows";
import { prepareWearColumns } from "../src/wear/engine";
import { DEFAULT_FOOD_WAFER, FoodWaferBite } from "../src/wear/foodWafer";
import type { HingeWearState } from "../src/wear/hingeClosure";
import { makeUpperTipFrames, UpperTipTraceAudit, type UpperTipFrame } from "../src/wear/upperTipPreview";
import { createUpperSetupMatrix } from "../src/wear/upperPose";
import { sampleFoodWaferPreview, type FoodWaferPreviewPatch, type WaferKnot } from "../src/wear/waferPreview";

const frame = { origin: [0, 0, 0] as Vec3, referenceRadius: 100, initialOpening: 3 };
function makeFrame(z: number): UpperTipFrame {
  return { apex: [100, 0, z], inverse: new Matrix4(), boundary: new Float32Array(),
    cap: new Box3(new Vector3(99, -.25, z), new Vector3(101, .25, z + 1)) };
}
const knot = (closure: number, pressure: number, z: number, upperSlipMm: number): WaferKnot => ({
  closure, pressure, top: [100, 3, z], bottom: [100, 2, z], upperSlipMm, lowerSlipMm: 0, compression: pressure,
});
const trace = (knots: WaferKnot[]): FoodWaferPreviewPatch => ({ knots, tear: Infinity, peakCompression: 1 });

describe("food routes at the original upper tips", () => {
  it("transforms the actual 1 mm slice with individual crown rotation and whole-row rotation and translation", () => {
    const crown = { positions: new Float32Array([0, 0, 0, -2, 3, -2, 3, 3, -2, 0, 3, 3]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2]) };
    const row = createCrownRows(crown, crown)[0], rotation: Vec3 = [21, -30, 63];
    const pose = { translation: [23, -12, 6] as Vec3, rotation: [-24, 9, 47] as Vec3 };
    const result = makeUpperTipFrames(crown, row, rotation, pose);
    const pivot = row.min.map((v, axis) => (v + row.max[axis]) / 2) as Vec3;
    const matrix = createUpperSetupMatrix(pose, pivot).multiply(makeCrownMatrices(row, rotation)[4]);
    expect(new Vector3(...result[4].apex).distanceTo(new Vector3().applyMatrix4(matrix))).toBeLessThan(1e-8);
    expect(result[4].boundary.length).toBe(18);
    for (let i = 0; i < result[4].boundary.length; i += 3) {
      expect(new Vector3().fromArray(result[4].boundary, i).applyMatrix4(matrix.clone().invert()).y).toBeCloseTo(1, 5);
    }
  });
  it("clips to the reached and loaded part of a route and counts upper sliding only inside the cap", () => {
    const audit = new UpperTipTraceAudit([makeFrame(1), makeFrame(8)], frame, 3);
    audit.observe(4, trace([knot(0, 0, 0, 0), knot(4, .4, 4, 4)]));
    const [inCap, missed] = audit.examples;
    expect(inCap.loadedPaths).toBe(1);
    expect(inCap.slideInCap).toBeCloseTo(1, 5);
    expect(inCap.pressure).toBeCloseTo(.2, 5);
    expect(inCap.closure).toBeCloseTo(2, 5);
    expect(missed.loadedPaths).toBe(0);
    expect(missed.distanceToApex).toBeCloseTo(5, 6);
    expect(missed.closure).toBe(3);
    audit.observe(5, trace([knot(0, .36, 1.05, 0), knot(1, .4, 1.05, 0), knot(3, .25, 1.05, 0)]));
    expect(inCap.loadedPaths).toBe(2);
    expect(inCap.patchIndex).toBe(5);
    expect(inCap.slideInCap).toBe(0);
    expect(inCap.pressure).toBe(.4);
    audit.observe(6, trace([knot(0, 0, 8.01, 0), knot(4, 0, 8.02, 0)]));
    expect(missed.loadedPaths).toBe(0);
    expect(missed.patchIndex).toBe(4);
  });
  it("includes a single loaded tip route in a large population and preserves the preview limit", () => {
    const count = 960, r = 100;
    const grid = { originX: r - .5, originZ: 0, spacing: 1, nx: 1, nz: count };
    const layers = (min: number, max: number) => ({ openColumns: 0, columns: Array.from({ length: count },
      () => [{ min, max, initialMin: min, initialMax: max }]) });
    const state = Object.assign(prepareWearColumns(grid, layers(2, 15), layers(-15, 0), { spacing: 1, slidingWear: true }, r),
      { hinge: { origin: [0, 0, 0], referenceRadius: r, distance: r, offset: 0, rearPoint: [r, 0, 0] } }) as HingeWearState;
    const wafer = new FoodWaferBite(state, 2, { ...DEFAULT_FOOD_WAFER, motion: "lower-carried", bridgeSpan: 0 }, 4, true);
    const location = sampleFoodWaferPreview(wafer.preview(.5), .5)[0].top;
    const cap = makeFrame(540.5);
    cap.cap = new Box3(new Vector3(location[0] - .2, location[1] - .2, 540.3), new Vector3(location[0] + .2, location[1] + .2, 540.7));
    const preview = wafer.preview(.5, undefined, [cap]);
    expect(preview.patches).toHaveLength(512);
    expect(preview.upperTips![0].loadedPaths).toBe(1);
    const tip = preview.upperTips![0];
    const site = sampleFoodWaferPreview(preview, tip.closure)[tip.patchIndex!];
    expect(site.top[2]).toBe(540.5);
    expect(site.pressure).toBeCloseTo(tip.pressure, 9);
    expect(tip.slideInCap).toBe(0);
  });
});

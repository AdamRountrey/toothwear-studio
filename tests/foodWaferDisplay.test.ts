import { Matrix4, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { chooseWaferSample, createWaferDisplay, waferPatchTrail } from "../src/wear/foodWaferDisplay";
import type { FoodWaferPreview } from "../src/wear/waferPreview";

type Site = Parameters<ReturnType<typeof createWaferDisplay>["update"]>[0][number];

function site(status: Site["status"], pressure = 0): Site {
  return {
    bottom: [8, 5, 2], top: [9, 7, 2], upperContact: status === "loaded" ? [10, 7, 2] : null,
    status, pressure, upperSlipMm: 0, lowerSlipMm: 0,
  };
}

describe("food patch display", () => {
  it("shows only live material and loaded contacts, and maps picked instances back to the correct sample", () => {
    const display = createWaferDisplay(3);
    const samples = [site("torn"), site("carried"), site("loaded", .12)];
    display.update(samples, .25, 2, true, true, true);
    expect(display.bodySites).toEqual([1, 2]);
    expect(display.upperSites).toEqual([2]);
    expect(display.lowerSites).toEqual([2]);
    expect(display.body.material.depthTest).toBe(false);
    const matrix = new Matrix4();
    display.body.getMatrixAt(1, matrix);
    // The ends of the displayed food patch follow its two solved world points.
    const top = new Vector3(0, .5, 0).applyMatrix4(matrix);
    const bottom = new Vector3(0, -.5, 0).applyMatrix4(matrix);
    expect(top.distanceTo(new Vector3(...samples[2].top))).toBeLessThan(1e-5);
    expect(bottom.distanceTo(new Vector3(...samples[2].bottom))).toBeLessThan(1e-5);
    display.upper.getMatrixAt(0, matrix);
    expect(new Vector3().setFromMatrixPosition(matrix).toArray()).toEqual([10, 7, 2]);
    display.update(samples, .25, 0, false, false, true);
    expect(display.upper.count).toBe(0);
    expect(display.lower.count).toBe(1);
    expect(display.body.material.depthTest).toBe(true);
    display.update([site("torn")], .25, 0, false, true, true);
    expect(display.body.count).toBe(0);
    expect(display.lower.count).toBe(0);
    display.dispose();
  });

  it("can focus a patch that reached pressure before tearing", () => {
    expect(chooseWaferSample([site("loaded", .1), site("torn")], [site("carried"), site("loaded", .2)])).toBe(1);
  });

  it("isolates one sample by ID and ends its closing trails exactly at tear", () => {
    const display = createWaferDisplay(3);
    display.update([site("carried"), site("loaded", .1), site("loaded", .2)], .25, 2, true, true, true, true);
    expect(display.bodySites).toEqual([2]);
    expect(display.upperSites).toEqual([2]);
    expect(display.lowerSites).toEqual([2]);
    const preview: FoodWaferPreview = {
      motion: "lower-carried", peakClosure: 2, spacing: .25, referenceRadius: 10, origin: [0, 0, 0], initialOpening: 0, pressureSlope: 1,
      patches: [{ tear: .7, peakCompression: .2, knots: [0, .4, .7].map(c => ({
        closure: c, bottom: [10, c, 0], top: [10, 1 + c, 1], pressure: 0, compression: 0, upperSlipMm: 0, lowerSlipMm: 0,
      })) }],
    };
    const trail = waferPatchTrail(preview, 0)!;
    expect(trail.lower[0]).toBeCloseTo(10, 5);
    expect(trail.lower.at(-2)).toBeCloseTo(10 * Math.sin(.07), 5);
    expect(trail.top.at(-2)).toBeCloseTo(10 * Math.sin(.17), 5);
    display.setTrail(trail, preview.spacing);
    display.setTrail(null, preview.spacing);
    display.dispose();
  });
});

import { Color, Matrix4, Vector3 } from "three";
import { expect, it } from "vitest";
import { createReducedFoodDisplay, reducedFoodFootprintColors } from "../src/wear/reducedFoodDisplay";
import type { ReducedFoodPreview, ReducedFoodPreviewFrame } from "../src/wear/reducedFoodPreview";

function frame(): ReducedFoodPreviewFrame {
  return {
    phase: "closing", closureMm: 1, angleDegrees: 2, torqueNm: 100,
    upperFoodN: 200, lowerFoodN: 190, escapedMm3: 1,
    sitePositions: new Float32Array([10, 20, 30, 20, 30, 40]),
    siteAxis: new Float32Array([1, 0, 0, 0, 1, 0]),
    siteThicknessMm: new Float32Array([.4, .6]),
    siteCoverage: new Float32Array([.5, 0]),
    sitePressureMPa: new Float32Array([.2, 0]),
    siteDamage: new Float32Array([0, 1]),
    stripPositions: new Float32Array([0, 0, 0, 2, 4, 0, 4, 0, 0, 8, 4, 0]),
    stripLoadN: new Float32Array([3, 0]),
    stripDamage: new Float32Array([0, 1]),
  };
}

function preview(sample: ReducedFoodPreviewFrame): ReducedFoodPreview {
  return {
    frames: [sample], leafOutlinePositions: new Float32Array([0, 0, 0, 2, 0, 0]),
    feedCenter: [1, 0, 0], gridSpacingMm: .25,
    totalSites: 100, sampledSites: 2, totalStrips: 200, sampledStrips: 2,
    initialClosureMm: -4, stopClosureMm: 1, torqueLimited: true,
  };
}

it("keeps actual food thickness and skips escaped samples while marking broken support with a gap", () => {
  const sample = frame(), display = createReducedFoodDisplay(preview(sample));
  display.update(sample, true, true, false);
  expect(display.sites.count).toBe(1);
  const transform = new Matrix4();
  display.sites.getMatrixAt(0, transform);
  const top = new Vector3(0, .5, 0).applyMatrix4(transform);
  const bottom = new Vector3(0, -.5, 0).applyMatrix4(transform);
  expect(top.distanceTo(bottom)).toBeCloseTo(.4, 5);
  expect(top.x).toBeCloseTo(10.2, 5);
  expect(bottom.x).toBeCloseTo(9.8, 5);
  expect(display.strips.geometry.drawRange.count).toBe(12);
  const positions = display.strips.geometry.getAttribute("position");
  // Broken support ends before the midpoint and resumes after it.
  expect(positions.getX(3)).toBeCloseTo(5.6, 5);
  expect(positions.getX(4)).toBeCloseTo(6.4, 5);
  expect(display.sites.material.depthTest).toBe(true);
  display.dispose();
});

it("reuses bounded display buffers across replay frames and changes visibility without rebuilding", () => {
  const sample = frame(), display = createReducedFoodDisplay(preview(sample));
  const positions = display.strips.geometry.getAttribute("position");
  const instanceBuffer = display.sites.instanceMatrix;
  display.update(sample, true, true, false);
  sample.sitePositions[0] += 5;
  sample.stripDamage.fill(0);
  display.update(sample, false, true, true);
  expect(display.strips.geometry.getAttribute("position")).toBe(positions);
  expect(display.sites.instanceMatrix).toBe(instanceBuffer);
  expect(display.strips.geometry.drawRange.count).toBe(4);
  expect(display.outlines.visible).toBe(false);
  expect(display.sites.visible).toBe(false);
  expect(display.strips.visible).toBe(true);
  expect(display.strips.material.depthTest).toBe(false);
  display.dispose();
  display.dispose();
});

it("distinguishes all three initial leaf footprints in one high-contrast line draw", () => {
  const sample = frame(), data = preview(sample);
  data.leafOutlinePositions = new Float32Array([0,0,0, 1,0,0, 2,0,0, 3,0,0, 4,0,0, 5,0,0]);
  const display = createReducedFoodDisplay(data);
  const colors = display.outlines.geometry.getAttribute("color");
  for (let leaf = 0; leaf < 3; leaf++) {
    const expected = new Color(reducedFoodFootprintColors[leaf]);
    for (let vertex = leaf * 2; vertex < leaf * 2 + 2; vertex++) {
      expect(colors.getX(vertex)).toBeCloseTo(expected.r, 6);
      expect(colors.getY(vertex)).toBeCloseTo(expected.g, 6);
      expect(colors.getZ(vertex)).toBeCloseTo(expected.b, 6);
    }
  }
  expect(display.outlines.material.vertexColors).toBe(true);
  expect(display.outlines.material.opacity).toBe(.95);
  display.dispose();
});

it("never draws blocked connections or their fracture markers, even through teeth", () => {
  const sample = frame(), display = createReducedFoodDisplay(preview(sample));
  sample.stripClear = new Uint8Array([0,0]);
  display.update(sample, true, true, true);
  expect(display.strips.geometry.drawRange.count).toBe(0);
  sample.stripClear[0] = 1;
  display.update(sample, true, true, true);
  expect(display.strips.geometry.drawRange.count).toBe(2);
  sample.stripClear[0] = 0;
  sample.stripClear[1] = 1;
  display.update(sample, true, true, true);
  expect(display.strips.geometry.drawRange.count).toBe(10);
  display.dispose();
});

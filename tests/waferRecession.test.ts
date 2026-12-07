import { describe, expect, it } from "vitest";
import { prepareWearColumns, type Interval } from "../src/wear/engine";
import { DEFAULT_FOOD_WAFER } from "../src/wear/foodWafer";
import { advanceSlidingBite } from "../src/wear/slidingWear";

const radius = 20;
function slab(min: number, max: number, slopeX = 0): Interval {
  return { min, max, initialMin:min, initialMax:max,
    initialMinSlope:[slopeX,0], initialMaxSlope:[slopeX,0] };
}

// The surfaces start 2 mm apart; only food carries load during the 1 mm
// stroke. A single radial column keeps the cylindrical metric exactly one.
function prepare(upper: Interval[][], lower: Interval[][]) {
  return Object.assign(prepareWearColumns(
    {originX:radius-.5, originZ:0, nx:1, nz:upper.length, spacing:1},
    {columns:upper,openColumns:0}, {columns:lower,openColumns:0}, {spacing:1,slidingWear:true}, radius),
    {hinge:{referenceRadius:radius}});
}
function profiles(height: number[]) {
  return prepare(height.map(h=>[slab(h+2,h+22)]),height.map(h=>[slab(h-20,h)]));
}
function bite(state: ReturnType<typeof prepare>, coefficient: number) {
  return advanceSlidingBite(state,1,.5,{targetTorque:1e5,contactStiffness:5},
    {foodWafer:{...DEFAULT_FOOD_WAFER,bridgeSpan:0,abrasionCoefficient:coefficient}});
}

describe("abrasive food recession of the relaxed tooth surface", () => {
  it("retains the pressure-sliding rate on an inclined plane and leaves a flat face still", () => {
    const state = profiles([0,2,4,6,8]);
    const result = bite(state,.05);
    expect(result.peakClosure).toBe(1);
    // Per-row lateral advance .5 × .05 × .4 MPa × 1 mm, local slope 2.
    expect(state.columns[2].upper[0].min).toBeCloseTo(6.02,11);
    expect(state.columns[2].lower[0].max).toBeCloseTo(3.98,11);
    expect(bite(profiles([3,3,3,3]),15).waferUpperVolume).toBe(0);
  });

  it("gives the same plane recession with the incline along or diagonal to the grid", () => {
    for (const radians of [0,Math.PI/4,Math.PI/2]) {
      const heights = Array.from({length:25},(_,cell)=>
        2*((cell%5-2)*Math.cos(radians)+(Math.floor(cell/5)-2)*Math.sin(radians)));
      const state = Object.assign(prepareWearColumns(
        {originX:radius-2.5,originZ:0,spacing:1,nx:5,nz:5},
        {columns:heights.map(h=>[slab(h+2,h+22)]),openColumns:0},
        {columns:heights.map(h=>[slab(h-20,h)]),openColumns:0}, {spacing:1,slidingWear:true},radius),
        {hinge:{referenceRadius:radius}});
      bite(state,.05);
      expect(state.columns[12].upper[0].min).toBeCloseTo(2.02,11);
      expect(state.columns[12].lower[0].max).toBeCloseTo(-.02,11);
    }
  });

  it("relaxes a cell-scale corrugation without overshooting either row, even above the step limit", () => {
    const state = profiles([0,1,0,1,0]);
    bite(state,15);
    // Total lateral advance is 3 mm on a 1 mm grid. With five stable steps
    // each of the low sites closes 60% of its remaining 1 mm height jump.
    const residual = .4**5;
    expect(state.columns[2].upper[0].min).toBeCloseTo(3-residual,10);
    expect(state.columns[1].lower[0].max).toBeCloseTo(residual,10);
    expect(state.columns[1].upper[0].min).toBe(3);
    expect(state.columns[2].lower[0].max).toBe(0);
  });

  it("does not transmit a loaded bite through a void if it exhausts the first surface", () => {
    const state = prepare([[slab(2,2.25,1),slab(4,6,1)]],[[slab(-12,0,1)]]);
    const result = bite(state,15);
    expect(result.waferUpperVolume).toBeCloseTo(.25,11);
    expect(state.columns[0].upperStart).toBe(1);
    expect(state.columns[0].upper[1].min).toBe(4);
    expect(result.waferLowerVolume).toBeCloseTo(3,11);
  });

  it("rejects an unresolvable single-bite dose before changing either row", () => {
    const state = profiles([0,1,2,3]);
    const unworn = structuredClone(state);
    expect(() => bite(state,1e300)).toThrow(/surface substeps per bite/);
    expect(state).toEqual(unworn);
    expect(bite(state,.05).waferUpperVolume).toBeGreaterThan(0);
  });
});

import { describe, expect, it } from "vitest";
import { prepareWearColumns, type Interval } from "../src/wear/engine";
import { DEFAULT_FOOD_WAFER, FoodWaferBite } from "../src/wear/foodWafer";
import type { HingeWearState } from "../src/wear/hingeClosure";

const radius = 10;
type Heights = Array<number | null>;

function surfaces(heights: Heights, upper: boolean): Interval[][] {
  return heights.map(height => {
    if (height === null) return [];
    const min = upper ? height : height - 10, max = upper ? height + 10 : height;
    return [{ min, max, initialMin: min, initialMax: max }];
  });
}

// Test food support alone, with identical area, radius and unit physical slopes.
function sample(upper: Heights, lower: Heights, span: number, closure = 1) {
  const grid = {originX:radius-.5, originZ:0, nx:1, nz:upper.length, spacing:1};
  const state = prepareWearColumns(grid,
    {columns:surfaces(upper,true), openColumns:0}, {columns:surfaces(lower,false), openColumns:0},
    {spacing:1, slidingWear:true}, radius);
  const hinge = Object.assign(state, {hinge:{referenceRadius:radius}}) as HingeWearState;
  const bite = new FoodWaferBite(hinge, 4, {...DEFAULT_FOOD_WAFER, bridgeSpan:span, abrasionCoefficient:.01}, 5);
  const dose = [new Float64Array(upper.length), new Float64Array(lower.length)];
  bite.applyWear(closure,.5,()=>1,(onUpper,cell,travel)=>{dose[onUpper ? 0 : 1][cell]+=travel;});
  return { torque:bite.moment.sample(closure,closure,false).total, dose };
}

describe("centered food support", () => {
  it("keeps a constant dose on the interior of uniform sloping faces", () => {
    const lower = Array.from({length:37},(_,z)=>z*.18), upper = lower.map(y=>y+2);
    const {dose} = sample(upper, lower, 8);
    for (const row of dose) {
      expect(row[10]).toBeGreaterThan(0);
      for (let z=10;z<27;z++) expect(row[z]).toBeCloseTo(row[10],12);
    }
  });

  it("preserves projected area on both faces through edges and holes", () => {
    const lower = [0,null,0,0,null,0,0], upper = [2,2,null,2,2,2,2];
    const {torque,dose} = sample(upper,lower,6);
    expect(torque).toBeGreaterThan(0);
    // 0.4 MPa over a unit projected cell, at 10 mm radius.
    expect(torque).toBeLessThanOrEqual(4*lower.filter(y=>y!==null).length + 1e-10);
    for (const row of dose) for (const amount of row) expect(amount).toBeLessThanOrEqual(.002 + 1e-12);
    expect(dose[0].reduce((sum,x)=>sum+x,0)).toBeCloseTo(dose[1].reduce((sum,x)=>sum+x,0),12);
    expect(dose[0][2]).toBe(0);
    expect(dose[1][1]).toBe(0);
  });

  it.each([3,7,20])("keeps every material site's dose when the grid is padded (span %s)", span => {
    const upper = [2,3,null,1], lower = [0,0,0,-1];
    const original = sample(upper,lower,span);
    const padded = sample([null,null,...upper,null],[null,null,...lower,null],span);
    expect(padded.torque).toBeCloseTo(original.torque,10);
    for (const row of [0,1]) original.dose[row].forEach((amount,i)=>{
      expect(padded.dose[row][i+2]).toBeCloseTo(amount,12);
    });
  });

  it("approaches the same result when a distant protrusion just enters the footprint", () => {
    const upper = [1,4,4,4,4,4,4], lower = [0,0,0,0,0,0,0];
    const before = sample(upper,lower,4-1e-7,3), after = sample(upper,lower,4+1e-7,3);
    expect(after.torque).toBeCloseTo(before.torque,5);
    after.dose[0].forEach((amount,i)=>expect(amount).toBeCloseTo(before.dose[0][i],8));
  });

  it("cannot wear two unopposed sites whose separation exceeds the specified span", () => {
    // A far-away same-column pair only makes the source grid a valid bite setup.
    const upper = [2,null,null,null,40], lower = [null,null,null,0,-10];
    const result = sample(upper,lower,2.9);
    expect(result.dose[0][0]).toBe(0);
    expect(result.dose[1][3]).toBe(0);
  });
});

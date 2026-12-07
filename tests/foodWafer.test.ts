import { describe, expect, it } from "vitest";
import { getWearSnapshot, prepareWearColumns, type Interval } from "../src/wear/engine";
import { DEFAULT_FOOD_WAFER, validateFoodWafer } from "../src/wear/foodWafer";
import { advanceSlidingBite } from "../src/wear/slidingWear";

const R = 10;
const soft = { ...DEFAULT_FOOD_WAFER, abrasionCoefficient: 0, bridgeSpan: 0 };
function cap(min: number, max: number, slope = 0): Interval {
  return { min, max, initialMin: min, initialMax: max, initialMinSlope: [slope, 0], initialMaxSlope: [slope, 0] };
}
function prepare(upper: Interval[][], lower: Interval[][]) {
  const state = prepareWearColumns({ originX: R - .5, originZ: 0, nx: 1, nz: upper.length, spacing: 1 },
    { columns:upper, openColumns:0 }, { columns:lower, openColumns:0 }, { spacing:1, slidingWear:true }, R);
  return Object.assign(state, { hinge:{ referenceRadius:R } });
}

describe("food borne by upper and lower tooth surfaces", () => {
  it("finds the first crossing of the wafer's interior torque peak even before teeth meet", () => {
    const state = prepare([[cap(2,12)]],[[cap(-10,0)]]);
    const stop = { targetTorque:2, contactStiffness:5 };
    // At the requested endpoint the wafer has torn and the teeth just meet.
    for (let bite=0; bite<2; bite++) {
      const result = advanceSlidingBite(state,2,.5,stop,{foodWafer:soft});
      expect(result.limitReason).toBe("torque");
      expect(result.peakClosure).toBeCloseTo(.5,9);
      expect(result.waferReversalTorque).toBeCloseTo(2,9);
      expect(result.reversalForce).toBe(0);
      expect(result.waferUpperVolume).toBe(0);
      expect(state.closure).toBe(0);
    }
  });

  it("shares one torque budget with direct tooth loading and reports its two contributions", () => {
    // Isolate the two flat faces with an empty column between them.
    const state = prepare([[cap(1,11)],[],[cap(3,13)]],[[cap(-10,0)],[],[cap(-10,0)]]);
    const stop = { targetTorque:32.4, contactStiffness:5 };
    const result = advanceSlidingBite(state,3,.5,stop,{foodWafer:soft});
    expect(result.peakClosure).toBeCloseTo(1.6,9);
    expect(result.reversalForce).toBeCloseTo(3,9);
    expect(result.waferReversalTorque).toBeCloseTo(2.4,9);
    expect(result.reversalTorque).toBeCloseTo(32.4,9);
  });

  it("catches exact tangency to the torque limit at a non-dyadic tear-law knot", () => {
    const state = prepare([[cap(2,12)]], [[cap(-10,0)]]);
    const result = advanceSlidingBite(state, 1.9, .5, {targetTorque:4,contactStiffness:5}, {foodWafer:soft});
    expect(result.peakClosure).toBeCloseTo(1,11);
    expect(result.limitReason).toBe("torque");
  });

  it("tears locally and updates unopposed but supported surfaces using the pressure–slip integral", () => {
    // Only z=2 has a direct pair, which is well clear of this trial. z=0 and
    // z=1 support a bridge, with lower and upper crowns on different cells.
    const makeState = () => prepare([[],[cap(2,12,1)], [cap(100,110)]],
      [[cap(-10,0,1)], [], [cap(-30,-20)]]);
    const stop = { targetTorque:100, contactStiffness:5 }, abrasive = { ...soft, bridgeSpan:3, abrasionCoefficient:.01 };
    const control = advanceSlidingBite(makeState(),3,.5,stop,{foodWafer:{...abrasive,abrasionCoefficient:0}});
    const state = makeState();
    const worn = advanceSlidingBite(state,3,.5,stop,{foodWafer:abrasive});
    expect(worn).toMatchObject({ peakClosure:control.peakClosure, reversalTorque:0, waferReversalTorque:0,
      closingUpperVolume:0, openingUpperVolume:0, stalled:false });
    // The two isolated sites overlap only part of a radius-1.5 disk.
    // The radial kernel's center, axis and diagonal weights are 729:125:1.
    // Two axial and four diagonal weights are present on both sides.
    const supportedFraction = (2*125 + 4)/(729 + 4*125 + 4);
    // On a fully supported site this loading at unit slope removes .002 mm³.
    expect(worn.waferUpperVolume).toBeCloseTo(.002*supportedFraction,12);
    expect(worn.waferLowerVolume).toBeCloseTo(.002*supportedFraction,12);
    expect(worn.cumulativeWaferLowerVolume).toBeCloseTo(state.removedLowerVolume,12);
    expect(getWearSnapshot(state).contactRemovedUpperVolume).toBe(0);
    expect(advanceSlidingBite(makeState(),3,.5,stop,{foodWafer:{...abrasive,bridgeSpan:0}}).waferUpperVolume).toBe(0);
  });

  it("seats within a narrow starting gap, and pure local normal motion gives no wafer abrasion", () => {
    const state = prepare([[cap(.1,12)]],[[cap(-10,0)]]);
    const result = advanceSlidingBite(state,.05,.5,{targetTorque:10,contactStiffness:5},{foodWafer:DEFAULT_FOOD_WAFER});
    expect(result.waferReversalTorque).toBeCloseTo(.2,10);
    expect(result.waferUpperVolume).toBe(0);
    expect(result.waferLowerVolume).toBe(0);
  });

  it("rejects invalid inputs before spending a bite", () => {
    for (const invalid of [{thickness:0},{bridgeSpan:-1},{yieldPressure:Infinity},{abrasionCoefficient:NaN},
      {thickness:1,yieldPressure:Number.MAX_VALUE,abrasionCoefficient:0}])
      expect(() => validateFoodWafer({...soft,...invalid})).toThrow();
    const state=prepare([[cap(2,12)]],[[cap(-10,0)]]);
    expect(() => advanceSlidingBite(state,3,.5,{targetForce:10,contactStiffness:5},{foodWafer:soft})).toThrow(/torque/);
    expect(state.closure).toBe(0);
  });
});

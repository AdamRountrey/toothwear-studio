import { describe, expect, it } from "vitest";
import {
  DEFAULT_HINGE_TORQUE_NM,
  DEFAULT_PAIR_STIFFNESS,
  modelMmPerUnit,
  nativeTorqueStop,
  referenceHingeTorqueNm,
} from "../src/wear/hingeLoadCalibration";

describe("physical calibration of the hinge stop", () => {
  it("shares bilateral force between sides exactly once", () => {
    expect(referenceHingeTorqueNm(388.66, 450)).toBeCloseTo(87.4485, 4);
    expect(referenceHingeTorqueNm(1036.42, 450)).toBeCloseTo(233.1945, 4);
    expect(DEFAULT_HINGE_TORQUE_NM).toBe(160);
    expect(nativeTorqueStop(160, 47.2, 1).targetTorque).toBe(160000);
  });

  it("represents the two assumed 10 mm supports in series", () => {
    expect(DEFAULT_PAIR_STIFFNESS).toBe(47.2);
    const pressure = 4; // N/mm²
    const totalCompressionMm = 2 * 10 * pressure / 944;
    expect(DEFAULT_PAIR_STIFFNESS * totalCompressionMm).toBeCloseTo(pressure);
  });

  it.each([["mm", 1], ["cm", 10]] as const)(
    "preserves physical force and torque when the model is in %s",
    (unit, scale) => {
      expect(modelMmPerUnit(unit)).toBe(scale);
      const area = 20 / scale ** 2;
      const interference = 0.1 / scale;
      const arm = 150 / scale;
      const physicalTorque = 94.4 * 0.15;
      const stop = nativeTorqueStop(physicalTorque, DEFAULT_PAIR_STIFFNESS, scale);
      const contactForce = stop.contactStiffness * area * interference;
      expect(contactForce).toBeCloseTo(94.4);
      expect(contactForce * arm).toBeCloseTo(stop.targetTorque);
    },
  );

  it("requires a known physical scale", () => {
    expect(modelMmPerUnit("u")).toBeUndefined();
    expect(modelMmPerUnit("other")).toBeUndefined();
    for (const scale of [0, -1, NaN, Infinity]) {
      expect(() => nativeTorqueStop(160, 47.2, scale)).toThrow(RangeError);
    }
  });
});

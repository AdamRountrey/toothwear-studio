export const TORQUE_SOURCE = "https://doi.org/10.1111/pala.12266";
export const STIFFNESS_SOURCE = "https://doi.org/10.1016/j.jbiomech.2009.05.016";

/** One side of a symmetrically loaded jaw. The adult outlever is perpendicular to the bite force. */
export function referenceHingeTorqueNm(bilateralForce: number, adultLeverMm: number): number {
  return (bilateralForce / 2) * (adultLeverMm / 1000);
}

// Button et al. (2016), Table 5, gives bilateral anterior bite forces in N.
// The adult-scaled anterior outlever is estimated from the lateral view in Fig. 5C.
export const ANTERIOR_BILATERAL_FORCE_N = [388.66, 1036.42] as const;
export const ADULT_ANTERIOR_LEVER_MM = 450;
const [lowForce, highForce] = ANTERIOR_BILATERAL_FORCE_N;
export const DEFAULT_HINGE_TORQUE_NM = Math.round(referenceHingeTorqueNm((lowForce + highForce) / 2, ADULT_ANTERIOR_LEVER_MM));

// Popowics et al. (2009), Table 1: apparent modulus of an occluding pig molar
// and its supporting jaw segment, measured across 200–440 N of axial load.
// Approximate each side as a 10 mm effective layer of the same nominal loaded
// area. The assumed thickness and two identical layers in series give N/mm³.
export const DEFAULT_PAIR_STIFFNESS = 944 / (2 * 10);

export function modelMmPerUnit(unit: string): number | undefined {
  if (unit === "mm") return 1;
  if (unit === "cm") return 10;
  return undefined;
}

/** Convert the physical stop to N·model-unit and the pressure slope to N/model-unit³. */
export function nativeTorqueStop(torqueNm: number, stiffnessPerMm3: number, mmPerUnit: number) {
  if (!Number.isFinite(mmPerUnit) || mmPerUnit <= 0) {
    throw new RangeError("A positive, finite model scale in mm per unit is required.");
  }
  return {
    targetTorque: torqueNm * 1000 / mmPerUnit,
    contactStiffness: stiffnessPerMm3 * mmPerUnit ** 3,
  };
}

/** Experimental effective properties shared by all three fresh leaf pieces.
 * Abrasion is a tooth/food-pair coefficient, not a calibrated plant trait. */
export interface ReducedFoodMaterial {
  /** Normal loading-envelope work per initial food volume (N·mm/mm³ = MPa). */
  effectiveReleaseWorkMPa: number;
  abrasionCoefficientMm2PerN: number;
  tearEnergyNPerMm: number;
  tearStrengthMPa: number;
  membraneModulusMPa: number;
  compressionModulusMPa: number;
  friction: number;
  leafThicknessMm: number;
  crushYieldMPa: number;
  crushHardeningMPa: number;
  maxPlasticStrain: number;
  minimumThicknessFraction: number;
}

export const DEFAULT_REDUCED_FOOD_MATERIAL: Readonly<ReducedFoodMaterial> = Object.freeze({
  effectiveReleaseWorkMPa: .08,
  abrasionCoefficientMm2PerN: .0005,
  tearEnergyNPerMm: .35,
  tearStrengthMPa: 2,
  membraneModulusMPa: 28,
  compressionModulusMPa: 4,
  friction: .25,
  leafThicknessMm: .24,
  crushYieldMPa: .35,
  crushHardeningMPa: .6,
  maxPlasticStrain: .72,
  minimumThicknessFraction: .12,
});

const fields: Record<keyof ReducedFoodMaterial, {label: string; zero?: boolean; max?: number; exclusiveMax?: boolean}> = {
  effectiveReleaseWorkMPa: {label: "Effective food release work density"},
  abrasionCoefficientMm2PerN: {label: "Food abrasion coefficient", zero: true},
  tearEnergyNPerMm: {label: "Food tear energy"},
  tearStrengthMPa: {label: "Food tensile strength"},
  membraneModulusMPa: {label: "Food tensile modulus"},
  compressionModulusMPa: {label: "Food compression modulus"},
  friction: {label: "Food friction coefficient", zero: true},
  leafThicknessMm: {label: "Individual leaf thickness"},
  crushYieldMPa: {label: "Food crush yield pressure", zero: true},
  crushHardeningMPa: {label: "Food crush hardening", zero: true},
  maxPlasticStrain: {label: "Maximum permanent compression", max: 1, exclusiveMax: true},
  minimumThicknessFraction: {label: "Residual thickness threshold", max: 1},
};

export type ReducedFoodLaw="connected"|"effective";
export function normalizeReducedFoodLaw(value:unknown="connected"):ReducedFoodLaw {
  if(value!=="connected"&&value!=="effective")throw Error("Unknown food contact law.");
  return value;
}

/** A finite softening envelope must reach its peak and release by zero gap.
 * This validates the effective constitutive approximation, not a leaf property. */
export function validateEffectiveFoodMaterial(material:ReducedFoodMaterial):void {
  const E=material.compressionModulusMPa,P=material.crushYieldMPa,W=material.effectiveReleaseWorkMPa;
  if(!(P>0&&P<E))throw Error("Effective food contact needs a positive peak pressure below its compression modulus.");
  const minimum=P*P/(2*E),maximum=P/2;
  if(!(W>minimum&&W<=maximum))throw Error(`Effective food release work must be greater than ${minimum.toPrecision(4)} and at most ${maximum.toPrecision(4)} N·mm/mm³ for this peak pressure and modulus.`);
}

/** Missing fields preserve historical runs. Copy values so an already-created
 * solver never changes if its caller edits the GUI settings object. */
export function normalizeReducedFoodMaterial(input?: unknown): ReducedFoodMaterial {
  if (input !== undefined && (!input || typeof input !== "object" || Array.isArray(input)))
    throw new Error("Food material properties must be a JSON object.");
  const source = (input ?? {}) as Record<string, unknown>;
  const result = {...DEFAULT_REDUCED_FOOD_MATERIAL};
  for (const key of Object.keys(fields) as (keyof ReducedFoodMaterial)[]) {
    const rule = fields[key], value = source[key] === undefined ? result[key] : source[key];
    if (typeof value !== "number" || !Number.isFinite(value) ||
        (rule.zero ? value < 0 : value <= 0) ||
        rule.max !== undefined && (rule.exclusiveMax ? value >= rule.max : value > rule.max)) {
      const range = rule.max !== undefined
        ? `greater than 0% and ${rule.exclusiveMax ? "less than" : "at most"} 100% (stored in run settings as a fraction greater than 0 and ${rule.exclusiveMax ? "less than" : "at most"} ${rule.max})`
        : rule.zero ? "zero or greater" : "greater than zero";
      throw new Error(`${rule.label} must be a finite number ${range}.`);
    }
    result[key] = value;
  }
  return result;
}

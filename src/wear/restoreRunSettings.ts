import type { ReducedFoodMode, VegetationSettings } from "./engine";
import type { Vec3 } from "./crownRows";
import { normalizeBundleVariation, type ReducedBundleVariation } from "./reducedBundle";
import { normalizeReducedFoodMaterial, normalizeReducedFoodLaw, type ReducedFoodMaterial, type ReducedFoodLaw } from "./reducedFoodMaterial";
import {normalizeFoodContactResolution,type FoodContactResolution} from "./foodSubcells";
import { validateContactSpread } from "./gaussianContact";
import { validateChipThickness } from "./thinWallChipping";
import { validateFoodWafer, type FoodWaferSettings } from "./foodWafer";
import type { JawMotion } from "./runControl";
import { validateHeadOnWear, validateSlidingForceStop, type HeadOnWearSettings, type SlidingForceStop } from "./slidingWear";

/** Control values, not a simulation checkpoint. Share is a fraction, not percent. */
export interface RestoredRunSettings {
  mode: "geometric";
  spacing: number;
  unit: string;
  autoOpen: boolean;
  startingGap?: number | null;
  contactSpread: number;
  chipThickness: number;
  slidingWear: boolean;
  slidingBiteTarget?: number;
  slidingForce?: SlidingForceStop;
  headOnWear?: HeadOnWearSettings;
  foodWafer?: FoodWaferSettings;
  reducedFood?: ReducedFoodMode;
  reducedFoodCenter?: Vec3;
  reducedBundleVariation?: ReducedBundleVariation;
  reducedFoodMaterial?: ReducedFoodMaterial;
  reducedFoodLaw?: ReducedFoodLaw;
  foodContactResolution?: FoodContactResolution;
  upperWearShare: number;
  increment: number;
  stopMode: "contact" | "total";
  stopDistance: number;
  jawMotion: JawMotion;
  hinge?: { distance: number; offset: number };
  targetPullDistance: number;
  pullIncrement: number;
  vegetation: VegetationSettings | null;
}

type Fields = Record<string, unknown>;
function fields(value: unknown, label: string): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be a JSON object.`);
  return value as Fields;
}
function number(value: unknown, label: string, min = -Infinity, max = Infinity, positive = false): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || positive && value <= 0)
    throw new Error(`Invalid ${label} in run settings.`);
  return value;
}
function choice<T extends string>(value: unknown, choices: readonly T[], label: string): T {
  if (typeof value !== "string" || !choices.includes(value as T)) throw new Error(`Invalid ${label} in run settings.`);
  return value as T;
}
function boolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`Invalid ${label} in run settings; use true or false.`);
  return value;
}
function optionalNumber(source: Fields, key: string, fallback: number, min = -Infinity, max = Infinity, positive = false): number {
  return source[key] === undefined ? fallback : number(source[key], key, min, max, positive);
}
function vegetationSettings(value: unknown): VegetationSettings | null {
  if (value === false || value === null) return null;
  const v = fields(value, "Vegetation settings");
  const result: VegetationSettings = {
    direction: choice(v.direction, ["+x", "-x", "+z", "-z"], "vegetation direction"),
    centerY: number(v.centerY, "vegetation centerY"),
    thickness: number(v.thickness, "vegetation thickness", 0, Infinity, true),
    abrasionRate: number(v.abrasionRate, "vegetation abrasionRate", 0),
    pullPerClosure: number(v.pullPerClosure, "vegetation pullPerClosure", 0),
    pathMode: choice(v.pathMode ?? "straight", ["straight", "flexible"] as const, "vegetation pathMode"),
    bendReach: optionalNumber(v, "bendReach", 0, 0),
    streamThickness: optionalNumber(v, "streamThickness", 0, 0),
  };
  if (!Number.isFinite(result.centerY - result.thickness / 2) || !Number.isFinite(result.centerY + result.thickness / 2))
    throw new Error("Vegetation band bounds must be finite.");
  return result;
}

/** Validate everything before the caller updates any React state. Supports both
 * sweep presets (settings.mode/spacing) and app reports (mode/grid.spacing).
 * Legacy pose-only JSON returns null and leaves the run controls untouched. */
export function restoreRunSettings(report: unknown, current: RestoredRunSettings): RestoredRunSettings | null {
  const root = fields(report, "Run report");
  if (root.settings === undefined) return null;
  const s = fields(root.settings, "Run settings");
  if (s.mode !== undefined && root.mode !== undefined && s.mode !== root.mode) throw new Error("Conflicting simulation modes in run JSON.");
  const mode = s.mode ?? root.mode;
  if (mode === "cycles" || (mode == null && s.hingeOrigin !== undefined && s.hingeAxis !== undefined)) {
    throw new Error("This file uses the retired upper-jaw hinge. To model a hinged bite, choose lower-jaw closure in Run.");
  }
  if (mode != null && mode !== "geometric") throw new Error("Invalid simulation mode in run settings.");
  const grid = root.grid == null ? {} : fields(root.grid, "Grid");
  const foodContactResolution = normalizeFoodContactResolution(s.foodContactResolution);
  // Settings store the BASE pitch; grid.spacing is the actual child pitch.
  // Converting the grid fallback once prevents halving again after import.
  const gridBaseSpacing = grid.spacing === undefined ? undefined : number(grid.spacing,"effective grid spacing",0,Infinity,true)*(foodContactResolution==="refined"?2:1);
  const spacing = number(s.spacing ?? gridBaseSpacing ?? current.spacing, "grid spacing", 0, Infinity, true);
  const units = root.units === "native model units (unspecified)" ? "u" : root.units;
  const force = s.slidingForce === undefined ? undefined : fields(s.slidingForce, "Sliding bite force settings");
  if (force?.targetTorque !== undefined && force.targetForce !== undefined)
    throw new Error("Choose one bite-force or hinge-torque target in run settings.");
  const headOn = s.headOnWear === undefined ? undefined : fields(s.headOnWear, "Head-on pressure wear settings");
  const wafer = s.foodWafer === undefined ? undefined : fields(s.foodWafer, "Food wafer settings");
  const next: RestoredRunSettings = {
    mode: "geometric", spacing, foodContactResolution,
    reducedFood: s.reducedFood === undefined ? undefined : choice(s.reducedFood, ["bundle","dry"] as const,"leaf bundle mode"),
    reducedFoodCenter: undefined,
    // Earlier reports repeat the same leaf placement each bite.
    reducedBundleVariation: normalizeBundleVariation(s.reducedBundleVariation as ReducedBundleVariation | undefined),
    // Older files used the historical fixed material, not the current UI values.
    reducedFoodMaterial: normalizeReducedFoodMaterial(s.reducedFoodMaterial),
    // Historical reports used connected ribbons; never silently change their law.
    reducedFoodLaw: normalizeReducedFoodLaw(s.reducedFoodLaw),
    unit: units === undefined ? current.unit : choice(units, ["u", "mm", "cm"], "unit label"),
    autoOpen: s.autoOpen === undefined ? current.autoOpen : boolean(s.autoOpen, "automatic opening"),
    // Missing in older reports: preserve their original preparation behavior.
    startingGap: s.startingGap == null ? null : number(s.startingGap, "startingGap", 0),
    // Older geometric reports predate these optional wear mechanisms.
    contactSpread: optionalNumber(s, "contactSpread", 0, 0),
    chipThickness: optionalNumber(s, "chipThickness", 0, 0),
    slidingWear: s.slidingWear === undefined ? false : boolean(s.slidingWear, "tooth sliding wear"),
    // Reports from the original sliding solver ended at peak closure.
    slidingBiteTarget: s.slidingBiteTarget === undefined ? undefined : number(s.slidingBiteTarget, "sliding bite count", 1),
    foodWafer: wafer && {
      ...(wafer.motion !== undefined && { motion: choice(wafer.motion, ["shared", "lower-carried"] as const, "food wafer motion") }),
      thickness: number(wafer.thickness, "wafer thickness", 0, Infinity, true),
      bridgeSpan: number(wafer.bridgeSpan, "wafer bridge span", 0),
      yieldPressure: number(wafer.yieldPressure, "wafer yield pressure", 0, Infinity, true),
      abrasionCoefficient: number(wafer.abrasionCoefficient, "wafer abrasion coefficient", 0),
    },
    slidingForce: force && {
      ...(force.targetTorque !== undefined
        ? { targetTorque: number(force.targetTorque, "target hinge torque", 0, Infinity, true) }
        : { targetForce: number(force.targetForce, "target bite force", 0, Infinity, true) }),
      contactStiffness: number(force.contactStiffness, "normal contact stiffness", 0, Infinity, true),
    },
    headOnWear: headOn && { recessionFraction: number(headOn.recessionFraction, "head-on recession fraction", 0, 1, true),
      ...(headOn.referencePressure !== undefined && { referencePressure: number(headOn.referencePressure, "reference contact pressure", 0, Infinity, true) }) },
    upperWearShare: optionalNumber(s, "upperWearShare", current.upperWearShare, 0, 1),
    increment: optionalNumber(s, "increment", current.increment, 0, Infinity, true),
    stopMode: s.stopMode === undefined ? current.stopMode : choice(s.stopMode, ["contact", "total"], "stop mode"),
    stopDistance: optionalNumber(s, "stopDistance", current.stopDistance, 0, Infinity, true),
    jawMotion: choice(s.jawMotion ?? "closing", ["closing", "hinge", "fixed"], "jaw motion"),
    hinge: undefined,
    // Earlier closing reports wrote these unused fields as null.
    targetPullDistance: s.targetPullDistance == null ? current.targetPullDistance : number(s.targetPullDistance, "targetPullDistance", 0, Infinity, true),
    pullIncrement: s.pullIncrement == null ? current.pullIncrement : number(s.pullIncrement, "pullIncrement", 0, Infinity, true),
    vegetation: s.vegetation === undefined ? null : vegetationSettings(s.vegetation),
  };
  if (next.slidingForce) {
    if (next.slidingBiteTarget === undefined) throw new Error("A load-based stop requires repeated sliding bites.");
    if (next.slidingForce.targetTorque !== undefined && (next.jawMotion !== "hinge" || next.unit === "u"))
      throw new Error("A hinge torque target requires hinged closure and known scan units (mm or cm).");
    validateSlidingForceStop(next.slidingForce);
  }
  if (next.slidingBiteTarget !== undefined && (!next.slidingWear || !Number.isSafeInteger(next.slidingBiteTarget)))
    throw new Error("Repeated sliding bites require tooth sliding wear and a positive whole-number bite count.");
  if (next.headOnWear) validateHeadOnWear(next.headOnWear, next.slidingForce);
  if (next.foodWafer) {
    if (next.slidingForce?.targetTorque === undefined || next.unit !== "mm")
      throw new Error("A food wafer requires a hinge torque limit and scan units in millimeters.");
    validateFoodWafer(next.foodWafer);
  }
  if (next.reducedFood) {
    if (next.unit !== "mm" || next.jawMotion !== "hinge" || !next.slidingForce?.targetTorque ||
        !next.slidingBiteTarget || next.upperWearShare !== .5 || next.foodWafer || next.headOnWear)
      throw new Error("The leaf bundle comparison requires repeated hinge bites in mm, a torque target and equal wear resistance.");
    if (s.reducedFoodCenter !== undefined) {
      if (!Array.isArray(s.reducedFoodCenter) || s.reducedFoodCenter.length !== 3)
        throw new Error("Food placement must contain three coordinates in millimeters.");
      next.reducedFoodCenter = s.reducedFoodCenter.map(v => number(v,"food placement")) as Vec3;
    }
  }
  if (next.foodContactResolution === "refined" && !next.reducedFood)
    throw new Error("Refined contact sampling requires the leaf-bundle or matched dry bite model.");
  if (next.slidingWear && (next.jawMotion === "fixed" || next.contactSpread !== 0 || next.chipThickness !== 0 || next.vegetation))
    throw new Error("Tooth sliding wear requires geometric closure with a moving jaw, zero contact spread, zero chipping and vegetation off.");
  if (next.jawMotion === "hinge") {
    const hinge = fields(s.hinge, "Geometric hinge");
    next.hinge = {
      distance: number(hinge.distance, "hinge distance", 0, Infinity, true),
      offset: number(hinge.offset, "vertical hinge offset"),
    };
    if (next.vegetation || next.chipThickness > 0)
      throw new Error("Hinged closure requires vegetation and thin-wall chipping to be turned off.");
  }
  validateContactSpread(spacing, next.contactSpread);
  validateChipThickness(spacing, next.chipThickness);
  if (next.chipThickness > 0 && next.vegetation) throw new Error("Thin-wall chipping cannot be combined with vegetation wear.");
  if (next.jawMotion === "fixed" && (!next.vegetation || next.chipThickness > 0))
    throw new Error("Fixed-jaw runs require vegetation wear and no thin-wall chipping.");
  return next;
}

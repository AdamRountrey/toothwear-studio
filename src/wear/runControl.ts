import type { ReducedFoodMode, VegetationSettings, WearSnapshot } from "./engine";
import type {Vec3} from "./crownRows";
import { normalizeBundleVariation, type ReducedBundleVariation } from "./reducedBundle";
import { normalizeReducedFoodMaterial, normalizeReducedFoodLaw, validateEffectiveFoodMaterial, type ReducedFoodMaterial, type ReducedFoodLaw } from "./reducedFoodMaterial";
import type { WearRequest } from "./protocol";
import { sameFoodWafer, validateFoodWafer, type FoodWaferSettings } from "./foodWafer";
import { DEFAULT_HEAD_ON_REFERENCE_PRESSURE, validateHeadOnWear, validateSlidingForceStop, type HeadOnWearSettings, type SlidingForceStop } from "./slidingWear";

export type JawMotion = "closing" | "hinge" | "fixed";
export interface GeometricRunSettings {
  jawMotion: JawMotion;
  target: number;
  step: number;
  share: number;
  vegetation?: VegetationSettings;
  pullTarget: number;
  pullStep: number;
  /** A positive count selects complete sliding bites. Omission selects a single closing stroke. */
  slidingBiteTarget?: number;
  slidingForce?: SlidingForceStop;
  headOnWear?: HeadOnWearSettings;
  foodWafer?: FoodWaferSettings;
  reducedFood?: ReducedFoodMode;
  reducedFoodCenter?: Vec3;
  reducedBundleVariation?: ReducedBundleVariation;
  reducedFoodMaterial?: ReducedFoodMaterial;
  reducedFoodLaw?: ReducedFoodLaw;
}

export function sameSlidingForce(a?: SlidingForceStop, b?: SlidingForceStop): boolean {
  return a?.targetForce === b?.targetForce && a?.targetTorque === b?.targetTorque && a?.contactStiffness === b?.contactStiffness;
}

export function sameHeadOnWear(a?: HeadOnWearSettings, b?: HeadOnWearSettings): boolean {
  return a?.recessionFraction === b?.recessionFraction &&
    (a?.referencePressure ?? DEFAULT_HEAD_ON_REFERENCE_PRESSURE) === (b?.referencePressure ?? DEFAULT_HEAD_ON_REFERENCE_PRESSURE);
}

export function slidingForceError(force?: SlidingForceStop, headOnWear?: HeadOnWearSettings, foodWafer?: FoodWaferSettings): string {
  try {
    if (force) validateSlidingForceStop(force);
    if (headOnWear) validateHeadOnWear(headOnWear, force);
    if (foodWafer) {
      if (force?.targetTorque === undefined) throw new Error("A food wafer requires a hinge torque limit.");
      validateFoodWafer(foodWafer);
    }
  }
  catch (error) { return error instanceof Error ? error.message : "Check the bite force and normal contact stiffness."; }
  return "";
}

export function geometricRunComplete(snapshot: WearSnapshot, settings: GeometricRunSettings): boolean {
  if (settings.jawMotion === "fixed") {
    // Exhausted opposing columns do not imply that exposed vegetation surfaces
    // are exhausted. Both rows can still abrade at a fixed, separated pose.
    return snapshot.vegetation.pullDistance >= settings.pullTarget - 1e-8
      || snapshot.remainingUpperVolume <= 0 && snapshot.remainingLowerVolume <= 0;
  }
  if (snapshot.slidingWear && settings.slidingBiteTarget !== undefined) {
    const last = snapshot.slidingBites;
    return (snapshot.slidingBites?.completedBites ?? 0) >= settings.slidingBiteTarget
      || !!last?.reducedFood && last.foodRoutingLimited === true
      || !!last?.stalled && last.requestedClosure === settings.target && last.upperShare === settings.share
        && sameSlidingForce(last.slidingForce, settings.slidingForce) && sameHeadOnWear(last.headOnWear, settings.headOnWear)
        && sameFoodWafer(last.foodWafer, settings.foodWafer)
      || (settings.foodWafer || settings.reducedFood === "bundle" ? snapshot.remainingUpperVolume <= 0 && snapshot.remainingLowerVolume <= 0 : snapshot.materialExhausted);
  }
  return snapshot.closure >= settings.target - 1e-8 || snapshot.materialExhausted || snapshot.slidingLoadLimited === true;
}

export function nextGeometricWearRequest(snapshot: WearSnapshot, settings: GeometricRunSettings, continuous = false):
  Extract<WearRequest, { type: "advance" | "vegetation" | "hinge-run" | "sliding-bites" }> | null {
  if (geometricRunComplete(snapshot, settings)) return null;
  if (settings.jawMotion === "fixed") {
    if (!settings.vegetation || !Number.isFinite(settings.pullTarget) || settings.pullTarget <= 0
      || !Number.isFinite(settings.pullStep) || settings.pullStep <= 0) return null;
    const distance = Math.min(settings.pullStep, settings.pullTarget - snapshot.vegetation.pullDistance);
    if (!(distance > 0) || snapshot.vegetation.pullDistance + distance === snapshot.vegetation.pullDistance) return null;
    return { type: "vegetation", distance, settings: settings.vegetation };
  }
  if (!Number.isFinite(settings.target) || settings.target <= 0) return null;
  if (snapshot.slidingWear && settings.slidingBiteTarget !== undefined) {
    if (!Number.isSafeInteger(settings.slidingBiteTarget) || settings.slidingBiteTarget < 1) return null;
    if (slidingForceError(settings.slidingForce, settings.headOnWear, settings.foodWafer)) return null;
    if (settings.slidingForce?.targetTorque !== undefined && settings.jawMotion !== "hinge") return null;
    let reducedBundleVariation: ReducedBundleVariation | undefined;
    let reducedFoodMaterial: ReducedFoodMaterial | undefined;
    if (settings.reducedFood) {
      try {
        reducedBundleVariation = normalizeBundleVariation(settings.reducedBundleVariation);
        reducedFoodMaterial = normalizeReducedFoodMaterial(settings.reducedFoodMaterial);
        if(settings.reducedFood==="bundle"&&normalizeReducedFoodLaw(settings.reducedFoodLaw)==="effective")validateEffectiveFoodMaterial(reducedFoodMaterial);
      }
      catch { return null; }
    }
    const stopAfter = continuous ? settings.slidingBiteTarget : (snapshot.slidingBites?.completedBites ?? 0) + 1;
    return { type: "sliding-bites", target: settings.target, share: settings.share, stopAfter,
      ...(settings.slidingForce && { slidingForce: settings.slidingForce }),
      ...(settings.headOnWear && { headOnWear: settings.headOnWear }),
      ...(settings.reducedFood && { reducedFood: settings.reducedFood, reducedFoodCenter: settings.reducedFoodCenter, reducedBundleVariation, reducedFoodMaterial, reducedFoodLaw:normalizeReducedFoodLaw(settings.reducedFoodLaw) }),
      ...(settings.foodWafer && { foodWafer: settings.foodWafer }) };
  }
  if (!Number.isFinite(settings.step) || settings.step <= 0) return null;
  const target = Math.min(settings.target, snapshot.closure + settings.step);
  if (!(target > snapshot.closure)) return null;
  if (continuous && settings.jawMotion === "hinge")
    return { type: "hinge-run", target: settings.target, step: settings.step, share: settings.share };
  return { type: "advance", target, share: settings.share, vegetation: settings.vegetation };
}

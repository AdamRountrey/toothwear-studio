import type { WearSnapshot } from "./engine";
import type { HingeClosureSettings } from "./hingeClosure";

type PreparedStroke = Pick<WearSnapshot, "initialOpening" | "firstContactClosure">;

/** Hinge angles in degrees. Raw teeth use the angle from setup; a prepared
 * lower mesh already contains the rotation of its simulation frame. */
export function lowerHingeDisplayAngles(frameAngle?: number, previewAngle?: number) {
  const absolute = previewAngle ?? frameAngle ?? 0;
  return { absolute, bakedDelta: frameAngle === undefined ? 0 : absolute - frameAngle };
}

/** Return a display pose only. Travel is arc length at the rear lower tooth. */
export function hingePreviewPose(
  fraction: number,
  hinge: HingeClosureSettings,
  stopMode: "contact" | "total",
  stopDistance: number,
  prepared?: PreparedStroke | null,
  biteRange?: {start: number; end: number},
) {
  const radius = Math.hypot(hinge.distance, hinge.offset);
  if (!(hinge.distance > 0) || !Number.isFinite(radius) || !Number.isFinite(fraction)
    || !(stopDistance > 0) || !Number.isFinite(stopDistance)) return null;

  // Until the grid supplies the seating and first contact, show the requested
  // stroke from the configured pose. The caller labels this as a setup preview.
  const firstContact = prepared?.firstContactClosure ?? 0;
  const startTravel = biteRange?.start ?? 0;
  const totalTravel = biteRange?.end ?? (stopMode === "contact" ? firstContact + stopDistance : stopDistance);
  const range = totalTravel - startTravel;
  if (!(range > 0)) return null;
  const travel = startTravel + Math.max(0, Math.min(1, fraction)) * range;
  const angleDegrees = (travel - (prepared?.initialOpening ?? 0)) / radius * (180 / Math.PI);
  if (!Number.isFinite(angleDegrees)) return null;
  const firstContactFraction = prepared && firstContact >= startTravel && firstContact <= totalTravel ? (firstContact-startTravel) / range : null;
  return { travel, totalTravel, startTravel, angleDegrees, firstContactFraction };
}

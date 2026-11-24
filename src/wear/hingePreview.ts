import type { WearSnapshot } from "./engine";
import type { HingeClosureSettings } from "./hingeClosure";

type PreparedStroke = Pick<WearSnapshot, "initialOpening" | "firstContactClosure">;

/** Return a display pose only. Travel is arc length at the rear lower tooth. */
export function hingePreviewPose(
  fraction: number,
  hinge: HingeClosureSettings,
  stopMode: "contact" | "total",
  stopDistance: number,
  prepared?: PreparedStroke | null,
) {
  const radius = Math.hypot(hinge.distance, hinge.offset);
  if (!(hinge.distance > 0) || !Number.isFinite(radius) || !Number.isFinite(fraction)
    || !(stopDistance > 0) || !Number.isFinite(stopDistance)) return null;

  // Until the grid supplies the seating and first contact, show the requested
  // stroke from the configured pose. The caller labels this as a setup preview.
  const firstContact = prepared?.firstContactClosure ?? 0;
  const totalTravel = stopMode === "contact" ? firstContact + stopDistance : stopDistance;
  const travel = Math.max(0, Math.min(1, fraction)) * totalTravel;
  const angleDegrees = (travel - (prepared?.initialOpening ?? 0)) / radius * (180 / Math.PI);
  if (!Number.isFinite(angleDegrees)) return null;
  const firstContactFraction = prepared && firstContact <= totalTravel ? firstContact / totalTravel : null;
  return { travel, totalTravel, angleDegrees, firstContactFraction };
}

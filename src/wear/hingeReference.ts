import { Vector3 } from "three";
import type { CrownRowLayout, Vec3 } from "./crownRows";
import type { HingeClosureSettings } from "./hingeClosure";
import type { SourceInfo } from "./protocol";
import { createUpperSetupMatrix, type UpperSetupPose } from "./upperPose";

/** Horizontal setback and vertical offset are independent world-axis distances. */
export function jawHingeOrigin(rearPoint: Vec3, hinge: HingeClosureSettings): Vec3 {
  return [rearPoint[0] - hinge.distance, rearPoint[1] + hinge.offset, rearPoint[2]];
}

/** Crown arrays identify the rear tooth. An imported solid only gives us the
 * posterior end of its occlusal bounds as an approximate landmark. */
export function rearLowerReference(
  sourceInfo: Pick<SourceInfo, "min" | "max">,
  layout: CrownRowLayout | undefined,
  pose: UpperSetupPose,
): Vec3 {
  const { min, max } = layout ?? sourceInfo;
  const pivot: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const landmark: Vec3 = layout ? layout.centers[0] : [min[0], max[1], pivot[2]];
  return new Vector3(...landmark).applyMatrix4(createUpperSetupMatrix(pose, pivot)).toArray();
}

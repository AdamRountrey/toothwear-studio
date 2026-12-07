import type { ElasticContactInput, ElasticContactResult } from "./elasticContactPatch.mjs";

export interface ContactCheckPatch {
  label: string;
  nx: number;
  nz: number;
  spacingMm: number;
  xMm: number[];
  zMm: number[];
  gapsMm: (number | null)[];
  upperSlopes?: (number|null)[];
  lowerSlopes?: (number|null)[];
}
export interface ContactCheckRequest {
  id: number;
  patches: ContactCheckPatch[];
  forceN: number;
  youngGPa: number;
}
export interface ContactCheckResult {
  patch: ContactCheckPatch;
  result: ElasticContactResult;
  boundaryForceFraction: number;
  maximumLoadedSlope: number;
  meanLoadedNormalMismatchDeg: number;
}
export type ContactCheckResponse = { id: number; results: ContactCheckResult[]; totalMs: number } | { id: number; error: string };

export const CONTACT_SPHERE_RADIUS_MM = 6.35;
/** Parabolic small-slope sphere/plane benchmark, the geometry assumed by Hertz. */
export function contactSpherePatches(): ContactCheckPatch[] {
  return [.03, .015].map((h, k) => {
    const n = k ? 43 : 23;
    const xMm: number[] = [], zMm: number[] = [], gapsMm: number[] = [];
    for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
      const u = (x - (n-1)/2)*h, v = (z - (n-1)/2)*h;
      xMm.push(u); zMm.push(v); gapsMm.push((u*u+v*v)/(2*CONTACT_SPHERE_RADIUS_MM));
    }
    return { label: k ? "Fine" : "Coarse", nx:n, nz:n, spacingMm:h, xMm, zMm, gapsMm };
  });
}
export function contactCheckInput(patch: ContactCheckPatch, reducedModulusMPa: number): ElasticContactInput {
  return { xMm:patch.xMm, zMm:patch.zMm, gapsMm:patch.gapsMm.map(v => v === null ? Infinity : v), spacingMm:patch.spacingMm, reducedModulusMPa };
}
export function boundaryLoadFraction(patch: ContactCheckPatch, forces: ArrayLike<number>): number {
  let total = 0, boundary = 0;
  for (let i=0;i<forces.length;i++) {
    const f=forces[i]; total+=f;
    if (i%patch.nx===0 || i%patch.nx===patch.nx-1 || i<patch.nx || i>=patch.nx*(patch.nz-1)) boundary+=f;
  }
  return total>0 ? boundary/total : 0;
}

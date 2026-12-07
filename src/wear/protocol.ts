import type { WearGeometry, WearSnapshot, VegetationSettings, ReducedFoodMode } from "./engine";
import type { VegetationTrace } from "./slidingVegetation";
import type { UpperSetupPose } from "./upperPose";
import type { BiteCycleMetrics, BiteCycleSettings } from "./biteCycles";
import type { CrownRotations, CrownRowLayout, Vec3 } from "./crownRows";
import type { CrownSpacingCheck } from "./crownSpacing";
import type { HingeClosureSettings } from "./hingeClosure";
import type { HeadOnWearSettings, SlidingForceStop } from "./slidingWear";
import type { FoodWaferPreview, FoodWaferSettings } from "./foodWafer";
import type { ReducedBundleVariation } from "./reducedBundle";
import type { ReducedFoodMaterial, ReducedFoodLaw } from "./reducedFoodMaterial";
import type { FoodContactResolution } from "./foodSubcells";
import type { BiteContactMap } from "./contactDiagnostics";
import type { ReducedFoodPreview } from "./reducedFoodPreview";
export type { BiteContactMap, BiteContactMapRow } from "./contactDiagnostics";

export type WearMode = "geometric" | "cycles";

export type MeshSource = { name: string; url?: string; file?: File };
export type SourceInfo = {
  name: string;
  vertices: number;
  triangles: number;
  min: [number, number, number];
  max: [number, number, number];
};
export type ComputePreference = "auto" | "cpu";
export interface WearComputeStatus {
  preference: ComputePreference;
  backend: "initializing" | "webgpu" | "cpu";
  meshBackend?: "gpu" | "cpu";
  materialBackend?: "gpu" | "cpu";
  contactBackend?: "gpu" | "cpu";
  cycleBackend?: "gpu" | "cpu";
  label?: string;
  reason?: string;
}
export interface WearTimings { solveMs: number; meshMs: number; previewMs: number }
export interface HingeFrame {
  origin: Vec3;
  rearPoint: Vec3;
  referenceRadius: number;
  /** Lower jaw's total Z rotation from its configured setup, including seating. */
  angleDegrees: number;
}
export type WearRequest =
  | { type: "compute"; preference: ComputePreference }
  | { type: "load"; sources: [MeshSource, MeshSource]; kind?: "crowns" | "rows" }
  | { type: "swap" }
  | { type: "crown-check"; requestId: number; pitch: number; rotations: CrownRotations }
  | { type: "prepare"; spacing: number; autoOpen: boolean; startingGap?: number | null; contactSpread?: number; chipThickness?: number; slidingWear?: boolean; foodContactResolution?: FoodContactResolution; upperPose?: UpperSetupPose; lowerPose?: UpperSetupPose; crownRotations?: CrownRotations; crownPitch?: number; mode?: WearMode; hinge?: HingeClosureSettings }
  | { type: "cycles"; settings: BiteCycleSettings; count: number }
  | { type: "advance"; target: number; share: number; vegetation?: VegetationSettings }
  | { type: "hinge-run"; target: number; step: number; share: number }
  | { type: "sliding-bites"; target: number; share: number; stopAfter: number; slidingForce?: SlidingForceStop; headOnWear?: HeadOnWearSettings; foodWafer?: FoodWaferSettings; reducedFood?: ReducedFoodMode; reducedFoodCenter?: Vec3; reducedBundleVariation?: ReducedBundleVariation; reducedFoodMaterial?: ReducedFoodMaterial; reducedFoodLaw?:ReducedFoodLaw }
  | { type: "pause-hinge" }
  | { type: "vegetation"; distance: number; settings: VegetationSettings }
  | { type: "trace"; requestId: number; settings: VegetationSettings }
  | { type: "trace-off" }
  | { type: "wafer-preview"; requestId: number; target: number; share: number; stop: SlidingForceStop; foodWafer: FoodWaferSettings }
  | { type: "reduced-food-preview"; requestId: number; target: number; torqueNm: number; stiffnessNPerMm3: number; feedCenter?: Vec3; bundleVariation?: ReducedBundleVariation; reducedFoodMaterial?: ReducedFoodMaterial; reducedFoodLaw?:ReducedFoodLaw }
  | { type: "sliding-surface-view"; unloaded: boolean }
  | { type: "reset" }
  | { type: "export"; row: "upper" | "lower" };

export type WearResponse =
  | { type: "sliding-surface-view"; unloaded: boolean; upper: WearGeometry & { colors: Float32Array }; lower: WearGeometry & { colors: Float32Array } }
  | { type: "compute-status"; status: WearComputeStatus }
  | { type: "crown-check"; requestId: number; result: CrownSpacingCheck }
  | { type: "crown-check-error"; requestId: number; message: string }
  | { type: "progress"; fraction: number; message: string }
  | { type: "loaded"; upper: WearGeometry; lower: WearGeometry; info: [SourceInfo, SourceInfo]; suggestedSpacing: number; crownRows?: [CrownRowLayout, CrownRowLayout] }
  | { type: "frame"; unloadedView?: boolean; upper: WearGeometry & { colors: Float32Array }; lower: WearGeometry & { colors: Float32Array }; snapshot: WearSnapshot; intermediateSnapshots?: WearSnapshot[]; warnings: string[]; grid: { nx: number; nz: number; spacing: number }; preparation?: { autoOpen: boolean; startingGap?: number | null; baseSpacing?: number; effectiveSpacing?: number; foodContactResolution?: FoodContactResolution; upperPose: UpperSetupPose; lowerPose?: UpperSetupPose; crownRotations?: CrownRotations; crownPitch?: number; hinge?: HingeClosureSettings }; trace?: VegetationTrace; traceRequestId?: number; timings?: WearTimings; mode?: WearMode; cycle?: BiteCycleMetrics; hinge?: HingeFrame; contactMap?: BiteContactMap }
  | { type: "trace"; requestId: number; trace: VegetationTrace; closure: number }
  | { type: "trace-error"; requestId: number; message: string }
  | { type: "wafer-preview"; requestId: number; preview: FoodWaferPreview }
  | { type: "wafer-preview-error"; requestId: number; message: string }
  | { type: "reduced-food-preview"; requestId: number; preview: ReducedFoodPreview }
  | { type: "reduced-food-preview-error"; requestId: number; message: string }
  | { type: "exported"; row: "upper" | "lower"; buffer: ArrayBuffer }
  | { type: "error"; message: string };

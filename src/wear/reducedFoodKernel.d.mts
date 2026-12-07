export interface ReducedNode {
  cell:number; x:number; z:number; r:number; metric:number; referenceArc:number; cosPlane:number;
  total:number; mask:number; lo:number; hi:number; upperCos:number; lowerCos:number;
  /** Canonical positive-angular unit normals in the radial/angular/Z frame. */
  upperNormalRadialAngularZ?:[number,number,number];
  lowerNormalRadialAngularZ?:[number,number,number];
}
export interface ReducedSite {node:ReducedNode;projectedAreaMm2:number;exitDistanceMm:number}
export interface ReducedPatch {
  cell:number; freeGapArc:number; tangentialRate:number; normalRate:number; area:number; lever:number;
}
/** Local compression contacts only. Bridge fracture and direct wear are not
 * included; this must not be presented as a whole-bundle energy balance. */
export interface ReducedLocalEnergy {
  contactWorkNmm:number;plasticNmm:number;frictionNmm:number;releasedNmm:number;
  geometryWorkNmm:number;storedNmm:number;residualNmm:number;
  maxEquilibriumResidualN:number;fallbacks:number;
}
/** Elastic/cohesive ribbons only. Signed compliance work accounts for changing
 * the material gauge length during pull-through; it is not jaw/friction work. */
export interface ReducedBridgeEnergy {
  storedNmm:number;fractureNmm:number;releaseNmm:number;extensionWorkNmm:number;
  complianceWorkNmm:number;residualNmm:number;
}
/** Sampled reference food volume, including initially inactive sampled sites.
 * This coverage ledger is not a full material-transport mass balance: ribbon
 * payout still has no material supply ledger. Legacy loss is not motion. */
export interface ReducedFoodTransport {
  mode:"retained"|"legacy";
  volumeInterpretation:"sampled-reference-coverage"|"effective-support-equivalent";
  initialReferenceVolumeMm3:number;retainedReferenceVolumeMm3:number;
  escapedReferenceVolumeMm3:number;massResidualMm3:number;
  movedReferenceVolumeMm3:number;reservoirReferenceVolumeMm3:number;events:never[];
  ribbonPayoutMm:number;ribbonPayoutHasMaterialLedger:false;
  escapeModel:"uncertified-coverage-removal"|"no-material-removal"|"effective-contact-release";
}
export type ReducedTransportDiagnostics=ReducedFoodTransport;
export interface EffectiveFoodDiagnostics {
  model:"local-compression-contact-release";releaseWorkDensityMPa:number;
  releasedEquivalentReferenceVolumeMm3:number;retainedEquivalentReferenceVolumeMm3:number;
  initialSampledReferenceVolumeMm3:number;contactReleaseWorkNmm:number;separationRelaxationWorkNmm:number;frictionWorkNmm:number;
  contactWorkNmm:number;storedNmm:number;balanceResidualNmm:number;representation:string;
}
export type ReducedEffectiveFoodDiagnostics=EffectiveFoodDiagnostics;
export interface ReducedTracePoint {
  phase:"closing"|"opening";closureMm:number;torqueNm:number;upperFoodN:number;lowerFoodN:number;
  directN:number;upperDoseNmm:number;lowerDoseNmm:number;escapedMm3:number;brokenStrips:number;
  upperProjectedN:number;lowerProjectedN:number;directTorqueNm:number;stripTorqueNm:number;
  localTorqueNm:number;frictionTorqueNm:number;
  maxDamage?:number;
  clearBridges?:number;loadedBridges?:number;tornBridges?:number;pullThroughMm?:number;peakBridgeN?:number;
  localEnergy?:ReducedLocalEnergy;
  bridgeEnergy?:ReducedBridgeEnergy;narrowRoutes?:number;
  /** Fixed-angle dry-contact loading/unloading: no displacement, work or wear. */
  staticContact?:boolean;
  /** Extra load on incompressible retained food at exactly fixed jaw angle. */
  staticFoodContact?:boolean;
}
export interface ReducedFoodPackingContact {
  closureLimitMm:number;activeProjectedAreaMm2:number;peakProjectedPressureMPa:number;
  upperReactionN:number;lowerReactionN:number;projectedReactionN:number;torqueNm:number;torqueResidualNm:number;contactCount:number;
  model:string;reactions:{cell:number;upperForceN:number;lowerForceN:number;projectedPressureMPa:number;projectedAreaMm2:number;leverMm:number}[];
}
export interface ReducedRigidContact {
  closureLimitMm:number;foodPackingLimitMm:number;activeAreaMm2:number;peakPressureMPa:number;
  reactionN:number;torqueNm:number;torqueResidualNm:number;contactCount:number;maxToothOverlapMm:number;
  contactToleranceMm:number;loadSharing:string;
  reactions:{cell:number;forceN:number;areaMm2:number;leverMm:number}[];
}
export interface ReducedGeometry {
  grid:{nx:number;nz:number};spacing:number;sites:ReducedSite[];patchColumns:ReducedPatch[];
  /** Obstacle samples beyond the initial leaf footprint; zero mask is no food. */
  transportNodes?:ReducedNode[];
  /** Complete bite horizon, independent of incremental packing/search ranges. */
  maxClosureMm?:number;
  /** Exact footprint-boundary query, cached at each site when first packed. */
  exitDistanceAt?:(x:number,z:number)=>number;
  feed:{leaves:{thickness:number}[]};setup:{stiffnessNPerMm3:number;torqueNm:number};
  material:{compressionModulusMPa:number;crushYieldMPa:number;crushHardeningMPa:number;maxPlasticStrain:number;
    minimumThicknessFraction:number;membraneModulusMPa:number;tearStrengthMPa:number;tearEnergyNPerMm:number;
    effectiveReleaseWorkMPa?:number};
  referenceRadius:number;initialClosureMm:number;checkThroughMm:number;initialOpening?:number;
}
declare const packed:unique symbol;
export interface ReducedCaptureState {
  foodLaw?:"connected"|"effective";
  sites:Float64Array;history:Float64Array;strips:Float64Array;stripHistory:Float64Array;
  directWear:Float64Array;damage:Float64Array;cells:number[];n:number;m:number;
  bridges?:Float64Array;bridgeHistory?:Float64Array;nb?:number;
  bridgeRoutes?:Float64Array;bridgeRouteOffsets?:number[];
  /** Four doubles per site: upper/lower compression coordinates and permanent compression in mm. */
  localState?:Float64Array;
  /** Trial LocalResult, including solved projected pressures at offsets 6 and 7. */
  localContact?:Float64Array;localContactStride?:number;
  bridgeFracture?:Float64Array;stripFracture?:Float64Array;bridgeRouteCounts?:Float64Array;
  foodConstraintPressures?:Float64Array;
}
export function prepareReducedModel(geometry:ReducedGeometry,options:{spanMm?:number;friction?:number;connectivity?:"neighbor"|"local";lockCoverage?:boolean;contactMode?:"penalty"|"rigid"|"rigid-retained";transportMode?:"retained"|"legacy";foodLaw?:"connected"|"effective"},module:WebAssembly.Module):{[packed]:true};
export function runReducedBite(prepared:ReturnType<typeof prepareReducedModel>,options:{stepMm:number;capture?:{
  maxFrames?:number;onFrame:(point:ReducedTracePoint,state:ReducedCaptureState)=>void;
}}):{
  stopClosureMm:number;trace:ReducedTracePoint[];
  rows:Record<"upper"|"lower",{doseNmm:number;nativeDose:Map<number,number>}>;
  directRecession:{cell:number;gapRecessionArc:number}[];
  diagnostics:{atReversal:ReducedTracePoint;stopReason:"torque-limit"|"geometry-range"|"routing-limit"|"rigid-contact"|"food-packing-limit"|"food-partition-limit"|"food-packing-contact";escapedMm3:number;
    contactMode:"penalty"|"rigid"|"rigid-retained";rigidContact?:ReducedRigidContact;foodPackingContact?:ReducedFoodPackingContact;maxToothOverlapMm?:number;targetTorqueNm:number;unmetTorqueNm:number;
    localEnergy:ReducedLocalEnergy;bridgeEnergy:ReducedBridgeEnergy;transport:ReducedFoodTransport;
    foodLaw:"connected"|"effective";effectiveFood?:EffectiveFoodDiagnostics};
};

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowDownToLine, ArrowLeftRight, Check, ChevronRight, Eye, Focus, Layers3, Leaf, LoaderCircle, Move3d, Pause, Play, Rotate3d, RotateCcw, SkipForward, Upload } from "lucide-react";
import { WearViewport, type WearMesh, type WearView, type WearShading } from "./WearViewport";
import type { VegetationDirection, VegetationSettings, WearSnapshot } from "./engine";
import type { ComputePreference, HingeFrame, SourceInfo, WearComputeStatus, WearRequest, WearResponse, WearTimings } from "./protocol";
import type { VegetationTrace } from "./slidingVegetation";
import { DEFAULT_HEAD_ON_RECESSION_FRACTION, DEFAULT_HEAD_ON_REFERENCE_PRESSURE, SLIDING_DEFLECTION_LIMIT, SLIDING_PRESSURE_LENGTH } from "./slidingWear";
import { identityUpperSetupPose, isValidUpperSetupPose, type UpperSetupPose } from "./upperPose";
import { makeCrownMatrices, crownRowPitch, spaceCrownRows, type CrownRowLayout } from "./crownRows";
import type { CrownSpacingCheck } from "./crownSpacing";
import nonImbricatedPreset from "./presets/nonImbricated.json";
import s128Preset from "./presets/s128.json";
import y13S083Preset from "./presets/y13S083.json";
import hinge65R40Preset from "./presets/hinge65R40.json";
import { crownRotationForEdit, estimateCrownReference, measureCrownInclination, measureCrownAxialYaw, type CrownAngleEdit } from "./crownOrientation";
import { CrownAngles } from "./CrownAngles";
import { crownGizmoAxis, type CrownGizmoMode } from "./crownGizmo";
import { matchCrownRowAngles } from "./linkedCrownAngles";
import { geometricRunComplete, nextGeometricWearRequest, slidingForceError, type GeometricRunSettings, type JawMotion } from "./runControl";
import { restoreRunSettings } from "./restoreRunSettings";
import { crownBaseHeight, type SetupExportFormat, type SetupExportRequest, type SetupExportResponse } from "./setupExport";
import { jawHingeOrigin, rearLowerReference } from "./hingeReference";
import { hingePreviewPose } from "./hingePreview";
import { HingeMotionControls } from "./HingeMotionControls";
import { WaferMotionControls } from "./WaferMotionControls";
import { ReducedFoodControls } from "./ReducedFoodControls";
import { ReducedFoodMaterialControls } from "./ReducedFoodMaterialControls";
import { normalizeReducedFoodMaterial, normalizeReducedFoodLaw, validateEffectiveFoodMaterial, type ReducedFoodMaterial, type ReducedFoodLaw } from "./reducedFoodMaterial";
import {normalizeFoodContactResolution,type FoodContactResolution} from "./foodSubcells";
import type { ReducedFoodPreview } from "./reducedFoodPreview";
import { BUNDLE_JITTER, BUNDLE_PLACEMENT_MODEL, normalizeBundleVariation, type ReducedBundleVariation } from "./reducedBundle";
import type { BiteContactMap } from "./protocol";
import { contactMetricLabels, contactScaleMaximum, isMechanismMetric, type BiteContactMetric, type BiteContactSelection } from "./biteContactDisplay";
import { BiteContactLegend } from "./BiteContactLegend";
import { HEAD_ON_MAX_SLIP, HEAD_ON_MAX_TANGENTIAL_SHARE } from "./contactDiagnostics";
import { DEFAULT_FOOD_WAFER, FOOD_WAFER_MODEL_VERSION, FOOD_WAFER_SOURCES, type FoodWaferPreview, type FoodWaferSettings } from "./foodWafer";
import { ADULT_ANTERIOR_LEVER_MM, ANTERIOR_BILATERAL_FORCE_N, DEFAULT_HINGE_TORQUE_NM, DEFAULT_PAIR_STIFFNESS, modelMmPerUnit, nativeTorqueStop, STIFFNESS_SOURCE, TORQUE_SOURCE } from "./hingeLoadCalibration";

type Row = "upper" | "lower";
type Rotation = [number, number, number];
type SetupTarget = Row | "upper-crown" | "lower-crown";
const defaultSlidingBiteCount = 100;
const usageNotice = "Experimental — not for research use. Simulated wear has not been validated.";
const defaultSlidingForce = { targetForce: 10000, contactStiffness: 1000 };
type WaferMode = "off" | "soft" | "mild";
const newWaferSettings: FoodWaferSettings = { ...DEFAULT_FOOD_WAFER, motion: "lower-carried" };
const identityCrownRotations = (): [Rotation, Rotation] => [[0, 0, 0], [0, 0, 0]];
type HistoryPoint = { closure: number; upper: number; lower: number; contact: number; contactUpper: number; contactLower: number; chippedUpper: number; chippedLower: number; slidingMaxDeflection?: number; slidingBites?: WearSnapshot["slidingBites"]; vegetationPull: number; vegetationUpper: number; vegetationLower: number; vegetationSettings: VegetationSettings | null };
function historyPoint(snapshot: WearSnapshot): HistoryPoint {
  return {
    closure: snapshot.closure,
    upper: snapshot.removedUpperVolume, lower: snapshot.removedLowerVolume,
    contact: snapshot.contactArea,
    contactUpper: snapshot.contactRemovedUpperVolume, contactLower: snapshot.contactRemovedLowerVolume,
    chippedUpper: snapshot.chippedUpperVolume ?? 0, chippedLower: snapshot.chippedLowerVolume ?? 0,
    slidingMaxDeflection: snapshot.slidingMaxDeflection,
    slidingBites: snapshot.slidingBites,
    vegetationPull: snapshot.vegetation.pullDistance, vegetationUpper: snapshot.vegetation.removedUpperVolume,
    vegetationLower: snapshot.vegetation.removedLowerVolume, vegetationSettings: snapshot.vegetation.settings,
  };
}
const format = (value: number | undefined, digits = 2) => value === undefined || !Number.isFinite(value) ? "—" : value.toLocaleString(undefined, { maximumFractionDigits: digits });
const duration = (milliseconds: number) => milliseconds < 1000 ? `${format(milliseconds, 0)} ms` : `${format(milliseconds / 1000, 2)} s`;
const download = (data: BlobPart, name: string, type: string) => {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
};

export function WearApp() {
  const worker = useRef<Worker>();
  const setupExportWorker = useRef<Worker>();
  const [setupExportBusy, setSetupExportBusy] = useState(false);
  const [setupExportCounts, setSetupExportCounts] = useState<[number, number]>([6, 6]);
  const [setupExportHeights, setSetupExportHeights] = useState<[number, number]>([10, 10]);
  const [setupExportFormat, setSetupExportFormat] = useState<SetupExportFormat>("stl");
  const run = useRef(false);
  const hingePausePending = useRef(false);
  const timer = useRef<number>();
  const manualPullPending = useRef(false);
  const initializeVegetationBand = useRef(true);
  const traceRequestId = useRef(0);
  const settings = useRef<GeometricRunSettings>({ target: 0, step: 0.25, share: 0.5, jawMotion: "closing", pullTarget: 250, pullStep: 25 });
  const [original, setOriginal] = useState<[WearMesh, WearMesh] | null>(null);
  const [surfaces, setSurfaces] = useState<[WearMesh, WearMesh] | null>(null);
  const [info, setInfo] = useState<[SourceInfo, SourceInfo] | null>(null);
  const [upperPose, setUpperPose] = useState<UpperSetupPose>(identityUpperSetupPose);
  const [upperPoseMode, setUpperPoseMode] = useState<"translate" | "rotate" | null>(null);
  const [lowerPose, setLowerPose] = useState<UpperSetupPose>(identityUpperSetupPose);
  const [lowerPoseMode, setLowerPoseMode] = useState<"translate" | "rotate" | null>(null);
  const [sourceCrownRows, setCrownRows] = useState<[CrownRowLayout, CrownRowLayout] | null>(null);
  const [crownPitch, setCrownPitch] = useState(27);
  const validCrownPitch = Number.isFinite(crownPitch) && crownPitch > 0 && crownPitch <= 1e6;
  const crownRows = useMemo(() => sourceCrownRows ? spaceCrownRows(sourceCrownRows, validCrownPitch ? crownPitch : crownRowPitch(sourceCrownRows[0])) : null, [sourceCrownRows, crownPitch, validCrownPitch]);
  const [crownRotations, setCrownRotations] = useState<[Rotation, Rotation]>(identityCrownRotations);
  const [linkCrownAngles, setLinkCrownAngles] = useState(false);
  const preparedAngleLink = useRef(false);
  const pendingAngleLink = useRef<boolean | null>(null);
  const crownCheckKey = JSON.stringify([crownPitch, crownRotations]);
  const crownCheckRequest = useRef({ id: 0, key: "" });
  const [crownCheck, setCrownCheck] = useState<{ key: string; result: CrownSpacingCheck } | null>(null);
  const [crownCheckError, setCrownCheckError] = useState("");
  const currentCrownCheck = crownCheck?.key === crownCheckKey ? crownCheck.result : null;
  const validCrownSpacing = !sourceCrownRows || validCrownPitch && currentCrownCheck?.clear === true;
  const [selectedCrowns, setSelectedCrowns] = useState<[number, number]>([2, 2]);
  const [crownEditing, setCrownEditing] = useState(false);
  const [crownGizmoMode, setCrownGizmoMode] = useState<CrownGizmoMode>("yaw");
  const [importKind, setImportKind] = useState<"rows" | "crowns">("rows");
  const [jawMotion, setJawMotion] = useState<JawMotion>("closing");
  const [panel, setPanel] = useState<"run" | "setup" | "display">("setup");
  const rail = useRef<HTMLElement>(null);
  const [setupTarget, setSetupTarget] = useState<SetupTarget>("upper");
  const [motionFraction, setMotionFraction] = useState<number | null>(null);
  const [showHinge, setShowHinge] = useState(true);
  const upperPreviewPose = useRef<UpperSetupPose>(identityUpperSetupPose());
  const upperPivot = useMemo<[number, number, number]>(() => info
    ? [0, 1, 2].map(axis => ((crownRows ?? info)[0].min[axis] + (crownRows ?? info)[0].max[axis]) / 2) as [number, number, number]
    : [0, 0, 0], [info, crownRows]);
  const lowerPivot = useMemo<Rotation>(() => info
    ? [0, 1, 2].map(axis => ((crownRows ?? info)[1].min[axis] + (crownRows ?? info)[1].max[axis]) / 2) as Rotation
    : [0, 0, 0], [info, crownRows]);
  const crownArrays = useMemo(() => crownRows && original ? {
    upper: { crown: original[0], transforms: makeCrownMatrices(crownRows[0], crownRotations[0]), pivots: crownRows[0].centers, base: crownRows[0].base },
    lower: { crown: original[1], transforms: makeCrownMatrices(crownRows[1], crownRotations[1]), pivots: crownRows[1].centers, base: crownRows[1].base },
  } : undefined, [crownRows, original, crownRotations]);
  const selectedRow: Row = setupTarget.startsWith("lower") ? "lower" : "upper";
  const selectedRowIndex = selectedRow === "upper" ? 0 : 1;
  const selectedPose = selectedRow === "upper" ? upperPose : lowerPose;
  const eachCrownTarget = setupTarget.endsWith("-crown");
  const crownReferences = useMemo(() => sourceCrownRows && original
    ? original.map((mesh, row) => estimateCrownReference(mesh, row === 0 ? "upper" : "lower")) : null, [sourceCrownRows, original]);
  const crownInclinations = useMemo(() => crownReferences?.map((reference, row) => reference
    ? measureCrownInclination(reference, crownRotations[row], row === 0 ? upperPose.rotation : lowerPose.rotation, row === 0 ? "upper" : "lower") : null),
    [crownReferences, crownRotations, upperPose.rotation, lowerPose.rotation]);
  const activeSetupMode = eachCrownTarget ? crownEditing ? "rotate" : null : selectedRow === "upper" ? upperPoseMode : lowerPoseMode;
  const [files, setFiles] = useState<[File | null, File | null]>([null, null]);
  const [snapshot, setSnapshot] = useState<WearSnapshot | null>(null);
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [grid, setGrid] = useState<{ nx: number; nz: number; spacing: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("Load two aligned toothrows to begin.");
  const [error, setError] = useState("");
  const [workerFailed, setWorkerFailed] = useState(false);
  const [compute, setCompute] = useState<WearComputeStatus>({ preference: "auto", backend: "initializing" });
  const [computeSwitching, setComputeSwitching] = useState(false);
  const [timings, setTimings] = useState<WearTimings | null>(null);
  const [spacing, setSpacing] = useState(0.5);
  const [linearContactSpread, setLinearContactSpread] = useState(0);
  const [hingeContactSpread, setHingeContactSpread] = useState(0);
  const [chipThickness, setChipThickness] = useState(0);
  const [slidingWear, setSlidingWear] = useState(false);
  const [repeatSliding, setRepeatSliding] = useState(true);
  const [slidingBiteCount, setSlidingBiteCount] = useState(defaultSlidingBiteCount);
  const [biteStop, setBiteStop] = useState<"indentation" | "force" | "torque">("indentation");
  const [forceStop, setForceStop] = useState(defaultSlidingForce);
  const [torqueNm, setTorqueNm] = useState(DEFAULT_HINGE_TORQUE_NM);
  const [pairStiffness, setPairStiffness] = useState(DEFAULT_PAIR_STIFFNESS);
  const [waferMode, setWaferMode] = useState<WaferMode>("off");
  const [reducedFood, setReducedFood] = useState<"bundle" | "dry">();
  const [reducedFoodCenter, setReducedFoodCenter] = useState<[number, number, number]>();
  const [reducedBundleVariation, setReducedBundleVariation] = useState<ReducedBundleVariation>({enabled: true, seed: 1});
  const [reducedFoodMaterial, setReducedFoodMaterial] = useState<ReducedFoodMaterial>(() => normalizeReducedFoodMaterial());
  const [reducedFoodLaw,setReducedFoodLaw]=useState<ReducedFoodLaw>("effective");
  const [foodContactResolution, setFoodContactResolution] = useState<FoodContactResolution>("standard");
  const [bundlePreview, setBundlePreview] = useState<ReducedFoodPreview | null>(null);
  const [bundlePreviewLoading, setBundlePreviewLoading] = useState(false);
  const [bundlePreviewError, setBundlePreviewError] = useState("");
  const [bundleFrame, setBundleFrame] = useState(0);
  const [showFoodBundle, setShowFoodBundle] = useState(true);
  const [showFoodStrips, setShowFoodStrips] = useState(true);
  const [foodXray, setFoodXray] = useState(true);
  const bundleRequestId = useRef(0);
  const [waferSettings, setWaferSettings] = useState<FoodWaferSettings>(newWaferSettings);
  const [showWafer, setShowWafer] = useState(true);
  const [waferPreview, setWaferPreview] = useState<FoodWaferPreview | null>(null);
  const [waferPreviewError, setWaferPreviewError] = useState("");
  const [waferProgress, setWaferProgress] = useState(0);
  const [waferJump, setWaferJump] = useState(0);
  const waferRequestId = useRef(0);
  const [headOnEnabled, setHeadOnEnabled] = useState(false);
  const [headOnPercent, setHeadOnPercent] = useState(DEFAULT_HEAD_ON_RECESSION_FRACTION * 100);
  const [referencePressure, setReferencePressure] = useState(DEFAULT_HEAD_ON_REFERENCE_PRESSURE);
  const [torqueReferenceMPa, setTorqueReferenceMPa] = useState(DEFAULT_HEAD_ON_REFERENCE_PRESSURE);
  const [step, setStep] = useState(0.25);
  const [depth, setDepth] = useState(5);
  const [stopMode, setStopMode] = useState<"contact" | "total">("contact");
  const [share, setShare] = useState(50);
  const [autoOpen, setAutoOpen] = useState(true);
  const [autoSeat, setAutoSeat] = useState(true);
  const [startingGap, setStartingGap] = useState(0.1);
  const [dirty, setDirty] = useState(false);
  const [unit, setUnit] = useState("mm");
  const [hingeDistanceEntry, setHingeDistance] = useState<number | null>(null);
  const hingeDistance = hingeDistanceEntry ?? (unit === "cm" ? 10 : 100);
  const [hingeOffset, setHingeOffset] = useState(0);
  const [hingeFrame, setHingeFrame] = useState<HingeFrame>();
  const [view, setView] = useState<WearView>("front");
  const [fitKey, setFitKey] = useState(0);
  const [showUpper, setShowUpper] = useState(true);
  const [unloadedView, setUnloadedView] = useState(false);
  const [showLower, setShowLower] = useState(true);
  const [showOriginal, setShowOriginal] = useState(false);
  const [shading, setShading] = useState<WearShading>("basic");
  const [ambientOcclusion, setAmbientOcclusion] = useState(true);
  const [contactMetric, setContactMetric] = useState<BiteContactMetric | "off">("off");
  const [contactMap, setContactMap] = useState<BiteContactMap | null>(null);
  const [contactPick, setContactPick] = useState<BiteContactSelection | null>(null);
  const [lightAngle, setLightAngle] = useState(135);
  const [cavityStrength, setCavityStrength] = useState(1);
  const [vegetationEnabled, setVegetationEnabled] = useState(false);
  const [vegetationDirection, setVegetationDirection] = useState<VegetationDirection>("+x");
  const [vegetationPathMode, setVegetationPathMode] = useState<"straight" | "flexible">("flexible");
  const [vegetationBendReach, setVegetationBendReach] = useState(2.5);
  const [vegetationCenterY, setVegetationCenterY] = useState(0);
  const [vegetationThickness, setVegetationThickness] = useState(5);
  const [vegetationStreamThickness, setVegetationStreamThickness] = useState(1);
  const [abrasionRate, setAbrasionRate] = useState(0.02);
  const [pullPerClosure, setPullPerClosure] = useState(10);
  const [pullDistance, setPullDistance] = useState(25);
  const [pullTarget, setPullTarget] = useState(250);
  const [showVegetation, setShowVegetation] = useState(true);
  const [showVegetationPaths, setShowVegetationPaths] = useState(true);
  const [showSlidingContacts, setShowSlidingContacts] = useState(true);
  const [vegetationXray, setVegetationXray] = useState(false);
  const [vegetationTrace, setVegetationTrace] = useState<VegetationTrace | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState("");
  const vegetationSettings: VegetationSettings = { direction: vegetationDirection, centerY: vegetationCenterY, thickness: vegetationThickness, abrasionRate, pullPerClosure,
    pathMode: vegetationPathMode, bendReach: vegetationPathMode === "flexible" ? vegetationBendReach : 0, streamThickness: vegetationStreamThickness };
  const validVegetation = Number.isFinite(vegetationCenterY) && Number.isFinite(vegetationThickness) && vegetationThickness > 0
    && Number.isFinite(vegetationStreamThickness) && vegetationStreamThickness >= 0
    && Number.isFinite(abrasionRate) && abrasionRate >= 0 && Number.isFinite(pullPerClosure) && pullPerClosure >= 0
    && (vegetationPathMode === "straight" || Number.isFinite(vegetationBendReach) && vegetationBendReach >= 0);
  const first = snapshot?.firstContactClosure ?? 0;
  const target = depth + (stopMode === "contact" ? first : 0);
  const closure = snapshot?.closure ?? 0;
  const fixedJaw = jawMotion === "fixed";
  const hinged = jawMotion === "hinge";
  const translationalGrid = !hinged;
  const contactSpread = hinged ? hingeContactSpread : linearContactSpread;
  const validHinge = !hinged || Number.isFinite(hingeDistance) && hingeDistance > 0 && Number.isFinite(hingeOffset);
  const rearPoint = useMemo(() => hinged && info && isValidUpperSetupPose(lowerPose)
    ? rearLowerReference(info[1], crownRows?.[1], lowerPose) : null, [hinged, info, crownRows, lowerPose]);
  const hingeOrigin: Rotation | undefined = hinged && rearPoint && validHinge
    ? jawHingeOrigin(rearPoint, { distance: hingeDistance, offset: hingeOffset }) : undefined;
  const cumulativePull = snapshot?.vegetation.pullDistance ?? 0;
  const noMaterial = !!snapshot && snapshot.remainingUpperVolume <= 0 && snapshot.remainingLowerVolume <= 0;
  const maxContactSpread = Number.isFinite(spacing) && spacing > 0 ? spacing * 16 / 3 : 0;
  const validContactSpread = Number.isFinite(contactSpread) && contactSpread >= 0 && contactSpread <= maxContactSpread;
  const validStartingGap = !autoSeat || Number.isFinite(startingGap) && startingGap >= 0;
  const validChipping = !translationalGrid || Number.isFinite(chipThickness) && chipThickness >= 0 && chipThickness <= spacing * 8 && !(chipThickness > 0 && vegetationEnabled);
  const gaussianPrepared = (snapshot?.contactSpread ?? 0) > 0;
  const repeatedSliding = slidingWear && !fixedJaw && repeatSliding;
  const lastSlidingBite = snapshot?.slidingBites;
  const slidingBitesDone = lastSlidingBite?.completedBites ?? 0;
  const mmPerUnit = modelMmPerUnit(unit);
  const torqueSelected = repeatedSliding && hinged && biteStop === "torque";
  const slidingForce = torqueSelected && mmPerUnit ? nativeTorqueStop(torqueNm, pairStiffness, mmPerUnit)
    : repeatedSliding && biteStop === "force" ? forceStop : undefined;
  const displayedMap = !dirty && surfaces && contactMetric !== "off" && contactMap?.bite === slidingBitesDone ? contactMap : null;
  const contactMaximum = useMemo(() => displayedMap && contactMetric !== "off"
    ? contactScaleMaximum(displayedMap, contactMetric) : 0, [displayedMap, contactMetric]);
  const nativeReferencePressure = torqueSelected && mmPerUnit ? torqueReferenceMPa * mmPerUnit ** 2 : referencePressure;
  const headOnWear = !reducedFood && slidingForce && headOnEnabled ? { recessionFraction: headOnPercent / 100, referencePressure: nativeReferencePressure } : undefined;
  const foodWafer = useMemo(() => !reducedFood && torqueSelected && waferMode !== "off"
    ? { ...waferSettings, abrasionCoefficient: waferMode === "soft" ? 0 : waferSettings.abrasionCoefficient } : undefined,
    [reducedFood, torqueSelected, waferMode, waferSettings]);
  const materialError = useMemo(() => {
    try { const material=normalizeReducedFoodMaterial(reducedFoodMaterial);if(reducedFood==="bundle"&&reducedFoodLaw==="effective")validateEffectiveFoodMaterial(material); return ""; }
    catch (cause) { return cause instanceof Error ? cause.message : "Check the food material properties."; }
  }, [reducedFoodMaterial,reducedFoodLaw,reducedFood]);
  const forceError = reducedFood && unit !== "mm" ? "Select millimetres in Setup to use the leaf-bundle model."
    : reducedFood && materialError ? materialError
    : reducedFood && (!Number.isInteger(reducedBundleVariation.seed) || reducedBundleVariation.seed < 0 || reducedBundleVariation.seed > 0xffffffff) ? "Use a whole-number bundle seed from 0 to 4294967295."
    : foodWafer && waferMode === "mild" && waferSettings.abrasionCoefficient === 0 ? "Choose the soft nonabrasive wafer for zero abrasion, or enter a positive food abrasion coefficient."
    : foodWafer && unit !== "mm" ? "Food wafer settings require scans in millimeters. Check the scan length unit in Setup."
    : torqueSelected && !mmPerUnit ? "Choose the scan length unit to apply a physical hinge torque." : slidingForceError(slidingForce, headOnWear, foodWafer);
  const runSettings: GeometricRunSettings = { jawMotion, target, step, share: share / 100,
    slidingBiteTarget: repeatedSliding ? slidingBiteCount : undefined, slidingForce, headOnWear, foodWafer, reducedFood, reducedFoodCenter, reducedBundleVariation, reducedFoodMaterial, reducedFoodLaw,
    vegetation: vegetationEnabled && translationalGrid ? vegetationSettings : undefined, pullTarget, pullStep: pullDistance };
  const complete = !!snapshot && !dirty && geometricRunComplete(snapshot, runSettings);
  const validRun = fixedJaw ? vegetationEnabled && validVegetation && Number.isFinite(pullTarget) && pullTarget > 0
      && Number.isFinite(pullDistance) && pullDistance > 0 && chipThickness === 0
    : validHinge && Number.isFinite(target) && depth > 0
      && (repeatedSliding ? Number.isSafeInteger(slidingBiteCount) && slidingBiteCount > 0 && !forceError : Number.isFinite(step) && step > 0)
      && (hinged || !vegetationEnabled || validVegetation);
  const locked = busy || setupExportBusy || running || workerFailed || computeSwitching || bundlePreviewLoading;
  const preparedStroke = !dirty && hingeFrame ? snapshot : null;
  const hasWornSurfaces = !!preparedStroke && (preparedStroke.removedUpperVolume > 0 || preparedStroke.removedLowerVolume > 0);
  const lastReduced = !dirty && lastSlidingBite?.reducedFood ? lastSlidingBite : undefined;
  const lastBiteRange = lastReduced ? { start:lastReduced.initialClosureMm, end:lastReduced.peakClosure } : undefined;
  const previewPose = hinged && original && hingeOrigin && !locked && (panel === "setup" || panel === "run" || panel === "display" && !!preparedStroke)
    ? hingePreviewPose(motionFraction ?? 0, { distance: hingeDistance, offset: hingeOffset }, stopMode, depth, preparedStroke, lastBiteRange) : null;
  const canPreview = previewPose !== null;
  const wantsWaferPreview = !!(showWafer && foodWafer && slidingForce && !forceError && preparedStroke?.slidingWear
    && canPreview && Number.isFinite(target) && target > 0);
  const activeWafer = wantsWaferPreview ? waferPreview : null;
  const previewHingeMotion = useCallback((fraction: number | null) => {
    setShowWafer(false);
    setMotionFraction(fraction);
  }, []);
  const waferTravel = (activeWafer?.peakClosure ?? 0) * (1 - Math.abs(2 * waferProgress - 1));
  const waferAngle = activeWafer && preparedStroke && hingeFrame
    ? (waferTravel - preparedStroke.initialOpening) / hingeFrame.referenceRadius * 180 / Math.PI : undefined;
  const activeBundle = reducedFood === "bundle" && preparedStroke && !locked && panel !== "setup" ? bundlePreview : null;
  const bundlePose = activeBundle?.frames[bundleFrame];
  const viewingMotion = !!bundlePose || canPreview && (motionFraction !== null || !!activeWafer);
  useEffect(() => {
    if (!canPreview) setMotionFraction(null);
  }, [canPreview]);
  const toothAxisReference = crownReferences?.[selectedRowIndex];
  const namedCrownRingAvailable = !!toothAxisReference && (crownGizmoMode === "free" || !!crownGizmoAxis(toothAxisReference,
    crownRotations[selectedRowIndex], selectedPose.rotation, selectedRow, crownGizmoMode));
  const positioningRows = panel === "setup";
  const showToothAxes = positioningRows && !!crownRows && !!toothAxisReference && !locked && !surfaces && activeSetupMode === "rotate";
  const vegetationStarted = (snapshot?.vegetation.pullDistance ?? 0) > 0;
  const vegetationLocked = locked || vegetationStarted || chipThickness > 0 || slidingWear;
  const setupStarted = closure > 0 || slidingBitesDone > 0 || vegetationStarted || !!lastSlidingBite?.reducedFood && lastSlidingBite.foodRoutingLimited === true;
  const hasResettableRun = !!snapshot && (setupStarted || dirty || complete);
  const poseLocked = locked || !original || setupStarted;
  const validUpperPose = isValidUpperSetupPose(upperPose);
  const validSetup = validUpperPose && isValidUpperSetupPose(lowerPose) && validHinge;
  const canPrepare = !!original && !locked && validSetup && validCrownSpacing && validContactSpread && validStartingGap && validChipping && Number.isFinite(spacing) && spacing > 0;
  if (validUpperPose) upperPreviewPose.current = upperPose;
  settings.current = runSettings;

  const post = (message: WearRequest) => worker.current?.postMessage(message);
  const clearTrace = () => { traceRequestId.current++; setVegetationTrace(null); setTraceLoading(false); setTraceError(""); post({ type: "trace-off" }); };
  const pause = () => {
    if (run.current && (hinged || repeatedSliding)) {
      hingePausePending.current = busy;
      post({ type: "pause-hinge" });
    }
    run.current = false; setRunning(false); window.clearTimeout(timer.current);
    setStatus(busy ? repeatedSliding ? "Pausing after the current bite…" : "Pausing after the current increment…" : "Paused. Continue the run or inspect the current pose.");
  };

  useEffect(() => {
    // A development hot refresh restarts workers: never keep a stale visible
    // result whose geometry is no longer owned by the active worker.
    setOriginal(null); setSurfaces(null); setInfo(null); setSnapshot(null);
    setContactMap(null); setContactPick(null);
    setWaferPreview(null); setWaferPreviewError(""); waferRequestId.current++;
    setBundlePreview(null); setBundlePreviewLoading(false); setBundlePreviewError(""); bundleRequestId.current++;
    setUpperPose(identityUpperSetupPose());
    setUpperPoseMode(null);
    setLowerPose(identityUpperSetupPose()); setLowerPoseMode(null);
    setCrownRows(null); setCrownRotations(identityCrownRotations()); setCrownEditing(false); setSelectedCrowns([2, 2]);
    setCrownCheck(null); setCrownCheckError(""); crownCheckRequest.current.id++;
    setSetupTarget("upper");
    setHistory([]); setWarnings([]); setGrid(null); setDirty(false);
    setBusy(false); setRunning(false); setError(""); setProgress(0); setWorkerFailed(false);
    setSetupExportBusy(false);
    setCompute({ preference: "auto", backend: "initializing" }); setComputeSwitching(false); setTimings(null);
    setVegetationTrace(null); setTraceLoading(false); setTraceError(""); traceRequestId.current++;
    setStatus("Load two aligned toothrows to begin.");
    initializeVegetationBand.current = true;
    const instance = new Worker(new URL("./wear.worker.ts", import.meta.url), { type: "module" });
    worker.current = instance;
    // An explicit launch link starts a fresh, unworn setup in this tab only.
    const launchParams = new URLSearchParams(window.location.search);
    const presetId = launchParams.get("preset")?.toLowerCase();
    const launchPreset = [nonImbricatedPreset, s128Preset, y13S083Preset, hinge65R40Preset].find(preset => preset.id === presetId);
    let presetPending = !!launchPreset;
    setPanel(launchPreset ? "run" : "setup");
    const fail = (message: string) => {
      pendingAngleLink.current = null;
      setBundlePreviewLoading(false); setBundlePreview(null); bundleRequestId.current++;
      run.current = false; hingePausePending.current = false; manualPullPending.current = false; setRunning(false); setBusy(false); setComputeSwitching(false); setError(message); setStatus("Check the setup and try again.");
    };
    instance.onerror = event => {
      setWorkerFailed(true);
      fail(event.message || "The wear worker stopped unexpectedly. Restart the app to continue.");
    };
    instance.onmessage = (event: MessageEvent<WearResponse>) => {
      const message = event.data;
      if (message.type === "crown-check" || message.type === "crown-check-error") {
        if (message.requestId === crownCheckRequest.current.id) {
          setCrownCheck(message.type === "crown-check" ? { key: crownCheckRequest.current.key, result: message.result } : null);
          setCrownCheckError(message.type === "crown-check-error" ? message.message : "");
        }
        return;
      }
      if (message.type === "compute-status") { setCompute(message.status); setComputeSwitching(message.status.backend === "initializing"); return; }
      if (message.type === "reduced-food-preview" || message.type === "reduced-food-preview-error") {
        if (message.requestId === bundleRequestId.current) {
          setBundlePreviewLoading(false);
          setBundlePreview(message.type === "reduced-food-preview" ? message.preview : null);
          setBundlePreviewError(message.type === "reduced-food-preview-error" ? message.message : "");
          setBundleFrame(0);
        }
        return;
      }
      if (message.type === "wafer-preview" || message.type === "wafer-preview-error") {
        if (message.requestId === waferRequestId.current) {
          setWaferPreview(message.type === "wafer-preview" ? message.preview : null);
          setWaferPreviewError(message.type === "wafer-preview-error" ? message.message : "");
        }
        return;
      }
      if (message.type === "sliding-surface-view") {
        setUnloadedView(message.unloaded); setSurfaces([message.upper, message.lower]); setBusy(false);
        return;
      }
      if (message.type === "trace") {
        if (message.requestId === traceRequestId.current) { setVegetationTrace(message.trace); setTraceLoading(false); setTraceError(""); }
        return;
      }
      if (message.type === "trace-error") {
        if (message.requestId === traceRequestId.current) { setVegetationTrace(null); setTraceLoading(false); setTraceError(message.message); }
        return;
      }
      if (message.type === "progress") { setProgress(message.fraction); setStatus(message.message); return; }
      if (message.type === "error") { fail(message.message); return; }
      if (message.type === "exported") {
        download(message.buffer, `${message.row}-worn.ply`, "application/octet-stream");
        setBusy(false); setStatus(`Exported ${message.row} row in its current assembly pose.`); return;
      }
      if (message.type === "loaded") {
        setContactMap(null); setContactPick(null);
        setOriginal([message.upper, message.lower]); setSurfaces(null); setInfo(message.info);
        setUpperPose(identityUpperSetupPose());
        setUpperPoseMode(null);
        setLowerPose(identityUpperSetupPose()); setLowerPoseMode(null);
        setCrownRows(message.crownRows ?? null); setCrownRotations(identityCrownRotations()); setCrownEditing(false); setSelectedCrowns([2, 2]);
        setSetupExportCounts([6, 6]);
        if (message.crownRows) setSetupExportHeights(message.crownRows.map(layout => Number(crownBaseHeight(layout).toPrecision(7))) as [number, number]);
        setLinkCrownAngles(false); preparedAngleLink.current = false; pendingAngleLink.current = null;
        setCrownPitch(message.crownRows ? crownRowPitch(message.crownRows[0]) : 27); setCrownCheck(null); setCrownCheckError("");
        setSetupTarget("upper");
        setSnapshot(null); setHistory([]); setWarnings([]); setGrid(null); setDirty(false); setTimings(null);
        setSpacing(message.suggestedSpacing); setLinearContactSpread(0); setHingeContactSpread(0); setStep(message.suggestedSpacing / 2);
        setSlidingWear(false);
        setRepeatSliding(true); setSlidingBiteCount(defaultSlidingBiteCount);
        setBiteStop("indentation"); setForceStop(defaultSlidingForce);
        setTorqueNm(DEFAULT_HINGE_TORQUE_NM); setPairStiffness(DEFAULT_PAIR_STIFFNESS);
        setWaferMode("off"); setWaferSettings(newWaferSettings); setShowWafer(true);
        setReducedFood(undefined); setReducedFoodCenter(undefined); setFoodContactResolution("standard"); setContactMetric("off");
        setHeadOnEnabled(false); setHeadOnPercent(DEFAULT_HEAD_ON_RECESSION_FRACTION * 100);
        setReferencePressure(DEFAULT_HEAD_ON_REFERENCE_PRESSURE);
        setTorqueReferenceMPa(DEFAULT_HEAD_ON_REFERENCE_PRESSURE);
        setVegetationThickness(message.suggestedSpacing * 10); setPullDistance(message.suggestedSpacing * 50); setPullTarget(message.suggestedSpacing * 500);
        setVegetationStreamThickness(message.suggestedSpacing * 2);
        setVegetationBendReach(message.suggestedSpacing * 5);
        initializeVegetationBand.current = true;
        setBusy(false); setProgress(0); setFitKey(key => key + 1);
        setStatus("Tooth rows loaded. Adjust their alignment if needed, then continue to Run.");
        if (presetPending && launchPreset && message.crownRows) {
          presetPending = false;
          setUnit("mm");
          const { setup, settings: p } = launchPreset;
          const count = Number(launchParams.get("slidingBites"));
          const launchSliding = Number.isSafeInteger(count) && count > 0 && p.mode === "geometric"
            && p.contactSpread === 0 && p.chipThickness === 0 && !p.vegetation;
          const wafer = launchParams.get("wafer") ?? "off";
          const bundle = launchParams.get("reducedFood");
          if (bundle !== null) {
            if ((bundle !== "bundle" && bundle !== "dry") || !launchSliding || !launchParams.has("hingeTorqueNm")
                || wafer !== "off" || launchParams.has("headOnPercent")) {
              fail("Select a leaf bundle or its dry control with repeated torque-limited hinge bites."); return;
            }
            setReducedFood(bundle);
            const launchFoodLaw=launchParams.get("foodLaw")??"effective";
            if(launchFoodLaw!=="effective"&&launchFoodLaw!=="connected"){fail("Choose effective or connected food contact.");return;}
            setReducedFoodLaw(launchFoodLaw);
            if (launchPreset.id === hinge65R40Preset.id) setReducedFoodCenter([4,29,-18]);
          }
          const waferMotion = launchParams.get("waferMotion") ?? "shared";
          if ((waferMotion !== "shared" && waferMotion !== "lower-carried") || (wafer === "off" && launchParams.has("waferMotion"))) {
            fail("Choose a food wafer and either shared or lower-carried food motion."); return;
          }
          if (wafer !== "off" && wafer !== "soft" && wafer !== "mild") {
            fail("Choose off, soft or mild for the food wafer."); return;
          }
          if (wafer !== "off" && (!launchSliding || !launchParams.has("hingeTorqueNm"))) {
            fail("A food wafer requires repeated bites with a hinge torque limit."); return;
          }
          const abrasionParam = launchParams.get("waferAbrasion");
          const abrasionCoefficient = abrasionParam === null ? DEFAULT_FOOD_WAFER.abrasionCoefficient : Number(abrasionParam);
          if (abrasionParam !== null && (wafer !== "mild" || !(abrasionCoefficient > 0) || !Number.isFinite(abrasionCoefficient))) {
            fail("A wafer abrasion coefficient requires the abrasive wafer and a positive finite value in MPa⁻¹."); return;
          }
          if (launchSliding) {
            setSlidingWear(true); setRepeatSliding(true); setSlidingBiteCount(count);
            if (launchParams.has("hingeTorqueNm")) {
              if (!("jawMotion" in p) || p.jawMotion !== "hinge" || launchParams.has("biteForce")) {
                fail("A hinge torque target requires hinged closure and a single bite-stop rule."); return;
              }
              const input = launchParams.get("hingeTorqueNm");
              const torque = input === "published" ? DEFAULT_HINGE_TORQUE_NM : Number(input);
              const stiffness = Number(launchParams.get("contactStiffness") ?? DEFAULT_PAIR_STIFFNESS);
              const percent = launchParams.has("headOnPercent") ? Number(launchParams.get("headOnPercent")) : undefined;
              const error = slidingForceError(nativeTorqueStop(torque, stiffness, 1), percent === undefined ? undefined : { recessionFraction: percent / 100 });
              if (error) { fail(error); return; }
              setBiteStop("torque"); setTorqueNm(torque); setPairStiffness(stiffness);
              setWaferMode(wafer);
              if (wafer !== "off") setWaferSettings({ ...DEFAULT_FOOD_WAFER, abrasionCoefficient, motion: waferMotion });
              if (percent !== undefined) { setHeadOnEnabled(true); setHeadOnPercent(percent); }
            } else if (launchParams.has("biteForce") || launchParams.has("contactStiffness")) {
              const force = { targetForce: Number(launchParams.get("biteForce")),
                contactStiffness: Number(launchParams.get("contactStiffness") ?? defaultSlidingForce.contactStiffness) };
              const percent = launchParams.has("headOnPercent") ? Number(launchParams.get("headOnPercent")) : undefined;
              const error = slidingForceError(force, percent === undefined ? undefined : { recessionFraction: percent / 100 });
              if (error) { fail(error); return; }
              setBiteStop("force"); setForceStop(force);
              if (percent !== undefined) { setHeadOnEnabled(true); setHeadOnPercent(percent); }
            }
          }
          const upper = { translation: [...setup.upper.translation], rotation: setup.upper.rotationDegrees };
          const launchUpperX = launchParams.get("upperX");
          if (launchUpperX !== null) {
            if (!launchUpperX.trim() || !Number.isFinite(Math.fround(Number(launchUpperX)))) {
              fail("The upper-row X position must be a finite scan coordinate."); return;
            }
            upper.translation[0] = Number(launchUpperX);
          }
          const lower = { translation: setup.lower.translation, rotation: setup.lower.rotationDegrees };
          if (!isValidUpperSetupPose(upper) || !isValidUpperSetupPose(lower)) { fail("Invalid saved crown setup."); return; }
          const rotations = setup.crowns.rotationsDegrees as [Rotation, Rotation];
          const hinge = "hinge" in p && p.jawMotion === "hinge" ? p.hinge : undefined;
          const gap = "startingGap" in p ? p.startingGap : null;
          const link = "linkAngles" in setup.crowns && setup.crowns.linkAngles && setup.crowns.yawConvention === "upright-edge-aligned-v1";
          pendingAngleLink.current = link;
          setLinkCrownAngles(link);
          setUpperPose(upper); setLowerPose(lower); setUpperPoseMode(null); setLowerPoseMode(null);
          setCrownRotations(rotations); setCrownPitch(setup.crowns.pitch);
          setJawMotion(hinge ? "hinge" : "closing"); setSpacing(p.spacing); setChipThickness(p.chipThickness);
          if (hinge) {
            setHingeDistance(hinge.distance); setHingeOffset(hinge.offset); setHingeContactSpread(p.contactSpread);
          } else setLinearContactSpread(p.contactSpread);
          setAutoOpen(p.autoOpen); setAutoSeat(gap !== null);
          if (gap !== null) setStartingGap(gap);
          setShare(p.upperWearShare * 100); setStep(p.increment);
          setStopMode(p.stopMode === "total" ? "total" : "contact"); setDepth(p.stopDistance); setVegetationEnabled(false);
          setBusy(true); setStatus(`Preparing crown rows at upper X ${upper.translation[0]} mm with the saved angles and spacing.`);
          // The worker independently checks crown clearance before sampling.
          instance.postMessage({ type: "prepare", spacing: p.spacing, autoOpen: p.autoOpen, startingGap: gap, hinge,
            contactSpread: p.contactSpread, chipThickness: p.chipThickness, slidingWear: launchSliding, upperPose: upper, lowerPose: lower,
            crownRotations: rotations, crownPitch: setup.crowns.pitch, mode: "geometric" } satisfies WearRequest);
        }
        return;
      }
      if (message.type === "frame") {
        setContactMap(message.contactMap ?? null); setContactPick(null);
        setHingeFrame(message.hinge);
        setTimings(message.timings ?? null);
        setSurfaces([message.upper, message.lower]); setSnapshot(message.snapshot);
        setUnloadedView(message.unloadedView ?? false);
        setVegetationTrace(message.traceRequestId === traceRequestId.current ? message.trace ?? null : null);
        if (message.traceRequestId === traceRequestId.current && message.trace) { setTraceLoading(false); setTraceError(""); }
        setWarnings(message.warnings); setGrid(message.grid); setDirty(false); setProgress(1); setBusy(false);
        const s = message.snapshot;
        setSlidingWear(s.slidingWear ?? false);
        // Frames report effective child pitch separately from the user's base
        // setting. Feeding child pitch back into Setup would halve it on reset.
        setSpacing(message.preparation?.baseSpacing ?? message.grid.spacing);
        setFoodContactResolution(message.preparation?.foodContactResolution ?? "standard");
        if (message.preparation) {
          if (pendingAngleLink.current !== null) {
            preparedAngleLink.current = pendingAngleLink.current;
            setLinkCrownAngles(pendingAngleLink.current); pendingAngleLink.current = null;
          }
          setAutoOpen(message.preparation.autoOpen); setUpperPose(message.preparation.upperPose);
          setAutoSeat(message.preparation.startingGap != null);
          if (message.preparation.startingGap != null) setStartingGap(message.preparation.startingGap);
          if (message.preparation.hinge) {
            setJawMotion("hinge");
            setHingeDistance(message.preparation.hinge.distance);
            setHingeOffset(message.preparation.hinge.offset);
          }
          setLowerPose(message.preparation.lowerPose ?? identityUpperSetupPose());
          setCrownRotations(message.preparation.crownRotations ?? identityCrownRotations());
          if (message.preparation.crownPitch) setCrownPitch(message.preparation.crownPitch);
        }
        if (message.hinge) setHingeContactSpread(s.contactSpread ?? 0);
        else {
          setLinearContactSpread(s.contactSpread ?? 0); setChipThickness(s.chipThickness ?? 0);
          if ((s.chipThickness ?? 0) > 0) { setVegetationEnabled(false); setJawMotion("closing"); }
        }
        if (initializeVegetationBand.current) { setVegetationCenterY(Number(s.recommendedVegetationCenterY.toPrecision(7))); initializeVegetationBand.current = false; }
        const points = (message.intermediateSnapshots ?? []).map(snapshot => historyPoint(snapshot));
        points.push(historyPoint(s));
        setHistory(previous => {
          if (!s.slidingBites?.completedBites && s.closure === 0 && s.vegetation.pullDistance === 0) return points;
          const last = previous.at(-1), first = points[0];
          return (last?.closure === first.closure && last.vegetationPull === first.vegetationPull && last.slidingBites?.completedBites === first.slidingBites?.completedBites ? previous.slice(0, -1) : previous).concat(points);
        });
        const config = settings.current;
        const finished = geometricRunComplete(s, config);
        const slidingResult = s.slidingBites;
        setStatus(slidingResult && config.slidingBiteTarget !== undefined
          ? slidingResult.reducedFood && slidingResult.foodRoutingLimited ? "Stopped at a food/contact model limit. The incomplete bite was not counted and its wear was discarded. Wear from earlier completed bites is preserved for inspection and export. Reset before starting another run."
            : slidingResult.stalled ? "Stopped after an entire bite produced no additional resolvable wear."
            : s.materialExhausted && !config.foodWafer && config.reducedFood !== "bundle" ? "Stopped after the opposing material was exhausted."
            : finished ? "Bites complete. The jaw has reopened. Choose Inspect to examine the worn teeth."
            : run.current ? `Completed ${format(slidingResult.completedBites, 0)} bites. The next bite starts on the worn surfaces.`
            : "Jaw reopened. Continue with the worn surfaces or inspect the last bite."
          : config.jawMotion === "fixed" ? s.remainingUpperVolume <= 0 && s.remainingLowerVolume <= 0
          ? "Stopped: no tooth material remains."
          : finished ? "Vegetation pull target reached. Jaw position stayed fixed; worn surfaces are ready to export."
          : run.current ? "Vegetation wear is advancing. Both toothrows stay at the current pose."
          : "Fixed-jaw vegetation ready. Run or step vegetation without closing the jaw."
          : manualPullPending.current ? `Vegetation pulled at fixed closure. ${format(s.vegetation.effectiveRecession, 3)} model units of cumulative nominal recession applied continuously at sliding contacts.`
          : s.slidingLoadLimited ? s.slidingLimitReason === "layer"
            ? "Closure stopped because the contacting material layers have no thickness left to compress at one grid location."
            : "Closure stopped because a contact reached the maximum elastic indentation."
          : s.materialExhausted ? `Stopped: all opposing material paths have been exhausted.${config.vegetation ? " Vegetation can still be pulled at this pose." : ""}`
          : finished ? "Preset stopping point reached. Worn surfaces are ready to export."
          : hingePausePending.current ? "Paused. Continue the run or inspect the current pose."
          : s.closure === 0 ? "Wear grid ready. Start the run or advance one increment."
          : s.slidingWear ? s.contactColumns === 0 ? "Approaching first tooth contact." : "Teeth are loaded. Sliding at their contact surfaces drives permanent wear."
          : s.contactColumns === 0 ? (s.contactSpread ?? 0) > 0
            ? "No direct same-cell contact at this pose. Gaussian neighboring-cell wear remains active during closure."
            : "No tooth-to-tooth contact at the current pose. Continue closure or inspect vegetation wear."
          : run.current ? "Mutual wear is advancing at the contacting surfaces." : "Current pose is in contact. Continue the run or export the worn surfaces.");
        manualPullPending.current = false;
        hingePausePending.current = false;
        if (run.current && !finished) {
          timer.current = window.setTimeout(() => {
            if (!run.current) return;
            const request = nextGeometricWearRequest(s, settings.current, true);
            if (!request) { run.current = false; setRunning(false); return; }
            setBusy(true);
            instance.postMessage(request);
          }, message.hinge || s.slidingBites ? 0 : 45);
        } else { run.current = false; setRunning(false); }
      }
    };
    if (launchPreset) {
      setBusy(true); setStatus(`Loading ${launchPreset.name} · six teeth per row…`);
      instance.postMessage({ type: "load", kind: "crowns", sources: [
        { name: launchPreset.sources[0], url: new URL(`${import.meta.env.BASE_URL}models/${launchPreset.sources[0]}`, document.baseURI).href },
        { name: launchPreset.sources[1], url: new URL(`${import.meta.env.BASE_URL}models/${launchPreset.sources[1]}`, document.baseURI).href },
      ] } satisfies WearRequest);
    }
    return () => { run.current = false; window.clearTimeout(timer.current); instance.terminate(); worker.current = undefined; setupExportWorker.current?.terminate(); setupExportWorker.current = undefined; };
  }, []);

  useEffect(() => {
    const requestId = ++crownCheckRequest.current.id;
    crownCheckRequest.current.key = crownCheckKey;
    setCrownCheck(null); setCrownCheckError("");
    if (!sourceCrownRows || !validCrownPitch || workerFailed) return;
    const debounce = window.setTimeout(() => post({ type: "crown-check", requestId, pitch: crownPitch, rotations: crownRotations }), 250);
    return () => { window.clearTimeout(debounce); if (crownCheckRequest.current.id === requestId) crownCheckRequest.current.id++; };
  }, [sourceCrownRows, crownCheckKey, validCrownPitch, workerFailed]);

  useEffect(() => {
    const requestId = ++waferRequestId.current;
    setWaferPreview(null); setWaferPreviewError(""); setWaferProgress(0);
    if (!wantsWaferPreview || !foodWafer) return;
    const stop = nativeTorqueStop(torqueNm, pairStiffness, 1); // Food runs use mm.
    const debounce = window.setTimeout(() => post({ type: "wafer-preview", requestId,
      target, share: share / 100, stop, foodWafer }), 120);
    return () => {
      window.clearTimeout(debounce);
      if (waferRequestId.current === requestId) waferRequestId.current++;
    };
  }, [wantsWaferPreview, preparedStroke, foodWafer, torqueNm, pairStiffness, target, share]);

  useEffect(() => {
    // Recorded contacts belong to these exact tooth surfaces and bite settings.
    // Discard them whenever a new simulation frame or setup arrives.
    bundleRequestId.current++;
    setBundlePreview(null); setBundlePreviewLoading(false); setBundlePreviewError(""); setBundleFrame(0);
  }, [snapshot, dirty, reducedFood, reducedFoodCenter, reducedBundleVariation, reducedFoodMaterial, reducedFoodLaw, torqueNm, pairStiffness, target]);

  function previewBundle() {
    if (locked || reducedFood !== "bundle" || !preparedStroke?.slidingWear || forceError || !validRun) return;
    const requestId = ++bundleRequestId.current;
    setBundlePreview(null); setBundlePreviewError(""); setBundlePreviewLoading(true); setMotionFraction(null);
    post({type: "reduced-food-preview", requestId, target, torqueNm, stiffnessNPerMm3: pairStiffness, feedCenter: reducedFoodCenter, bundleVariation: reducedBundleVariation, reducedFoodMaterial,reducedFoodLaw});
  }

  const preparedForTrace = !!snapshot && !dirty;
  const wantsTrace = translationalGrid && vegetationEnabled && (showVegetationPaths || showSlidingContacts);
  useEffect(() => {
    const requestId = ++traceRequestId.current;
    // Drop remembered previews immediately: an older setting must never appear
    // over newer geometry while the debounced request is being prepared.
    post({ type: "trace-off" });
    setVegetationTrace(null); setTraceError("");
    if (!preparedForTrace || !wantsTrace || !validVegetation || workerFailed) { setTraceLoading(false); return; }
    setTraceLoading(true);
    const debounce = window.setTimeout(() => post({ type: "trace", requestId, settings: {
      direction: vegetationDirection, pathMode: vegetationPathMode, bendReach: vegetationPathMode === "flexible" ? vegetationBendReach : 0,
      centerY: vegetationCenterY, thickness: vegetationThickness, streamThickness: vegetationStreamThickness, abrasionRate, pullPerClosure,
    } }), 140);
    return () => { window.clearTimeout(debounce); if (traceRequestId.current === requestId) traceRequestId.current++; };
  }, [preparedForTrace, wantsTrace, validVegetation, workerFailed, vegetationDirection, vegetationPathMode, vegetationBendReach, vegetationCenterY, vegetationThickness, vegetationStreamThickness, abrasionRate, pullPerClosure]);

  const load = (local: boolean) => {
    clearTrace();
    if (local) setUnit("mm");
    pause(); setBusy(true); setError(""); setStatus("Reading toothrow files…"); setProgress(0);
    post({ type: "load", kind: !local && importKind === "crowns" ? "crowns" : undefined, sources: local ? [
      { name: "1aligned.ply", url: new URL(`${import.meta.env.BASE_URL}models/1aligned.ply`, document.baseURI).href }, { name: "2aligned.ply", url: new URL(`${import.meta.env.BASE_URL}models/2aligned.ply`, document.baseURI).href }
    ] : [{ name: files[0]!.name, file: files[0]! }, { name: files[1]!.name, file: files[1]! }] });
  };
  const loadCrowns = () => {
    setUnit("mm");
    clearTrace(); pause(); setBusy(true); setError(""); setStatus("Loading single crowns and building six teeth per row…"); setProgress(0);
    post({ type: "load", kind: "crowns", sources: [
      { name: "Camarasaurus_crown_hole_upper.stl", url: new URL(`${import.meta.env.BASE_URL}models/Camarasaurus_crown_hole_upper.stl`, document.baseURI).href },
      { name: "Camarasaurus_crown_hole_lower.stl", url: new URL(`${import.meta.env.BASE_URL}models/Camarasaurus_crown_hole_lower.stl`, document.baseURI).href },
    ] });
  };
  const stopSetupTools = () => { setUpperPoseMode(null); setLowerPoseMode(null); setCrownEditing(false); };
  const prepare = (reset = false, forFixedJaw = false) => {
    if (!original || locked || !reset && (!validSetup || !validCrownSpacing || !validContactSpread || !validStartingGap || !forFixedJaw && !validChipping || !Number.isFinite(spacing) || spacing <= 0)) return;
    if (forFixedJaw) { setChipThickness(0); setSlidingWear(false); setJawMotion("fixed"); setVegetationEnabled(true); }
    if (!reset) showPanel("run");
    clearTrace();
    pause(); setBusy(true); setError(""); setStatus(reset ? "Restoring unworn teeth…" : "Sampling solid tooth geometry…"); setProgress(0);
    setSnapshot(null); setSurfaces(null); setHistory([]); setTimings(null);
    stopSetupTools();
    pendingAngleLink.current = reset ? preparedAngleLink.current : linkCrownAngles;
    if (!reset && hinged) setHingeDistance(hingeDistance);
    post(reset ? { type: "reset" } : {
      type: "prepare", spacing, autoOpen, startingGap: autoSeat ? startingGap : null,
      foodContactResolution: reducedFood && !forFixedJaw ? foodContactResolution : "standard",
      contactSpread, chipThickness: translationalGrid && !forFixedJaw ? chipThickness : 0,
      slidingWear: !fixedJaw && !forFixedJaw && slidingWear,
      hinge: hinged && !forFixedJaw ? { distance: hingeDistance, offset: hingeOffset } : undefined,
      upperPose, lowerPose, crownRotations, crownPitch, mode: "geometric"
    });
  };
  const invalidateSetup = (message: string) => {
    clearTrace();
    setDirty(true); setError("");
    // A setup edit invalidates sampling. Preview raw sources in the new pose;
    // simulation and exports stay unavailable until that pose is prepared.
    setSnapshot(null); setSurfaces(null); setHistory([]); setGrid(null); setWarnings([]); setTimings(null);
    setStatus(message);
  };
  const matchingCrownRotations = (rotations: [Rotation, Rotation], driver: Row, wholeRows: [Rotation, Rotation] = [upperPose.rotation, lowerPose.rotation]) => {
    if (!crownReferences) throw new Error("Load both single-crown arrays before linking their angles.");
    return matchCrownRowAngles(crownReferences, rotations, wholeRows, driver);
  };
  const changeRowPose = (row: Row, next: UpperSetupPose) => {
    if (poseLocked) return;
    if (!isValidUpperSetupPose(next)) { setError("Setup pose must contain finite translation and rotation values."); return; }
    const previous = row === "upper" ? upperPose : lowerPose;
    if (linkCrownAngles && next.rotation.some((v, i) => v !== previous.rotation[i])) {
      try {
        const wholeRows: [Rotation, Rotation] = row === "upper" ? [next.rotation, lowerPose.rotation] : [upperPose.rotation, next.rotation];
        setCrownRotations(matchingCrownRotations(crownRotations, row, wholeRows));
      } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return; }
    }
    (row === "upper" ? setUpperPose : setLowerPose)(next);
    invalidateSetup("Whole-row setup preview. Prepare the wear grid to apply this pose.");
  };
  const changeUpperPose = (next: UpperSetupPose) => changeRowPose("upper", next);
  const changeLowerPose = (next: UpperSetupPose) => changeRowPose("lower", next);
  const changeCrownRotation = (row: Row, rotation: Rotation): string | null => {
    if (poseLocked || !crownRows) return "Reset to unworn crown arrays before editing their angles.";
    if (!isValidUpperSetupPose({ translation: [0, 0, 0], rotation })) return "Use finite crown rotation values.";
    try {
      const next: [Rotation, Rotation] = row === "upper" ? [[...rotation], crownRotations[1]] : [crownRotations[0], [...rotation]];
      setCrownRotations(linkCrownAngles ? matchingCrownRotations(next, row) : next);
      invalidateSetup(linkCrownAngles ? "Upper and lower crown angles matched. Prepare the wear grid to apply these rotations."
        : `All six ${row} crowns rotate about their own centers. Prepare the wear grid to apply this tilt.`);
      return null;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(message); return message;
    }
  };
  const changeCrownAngleLink = (enabled: boolean) => {
    if (poseLocked || !crownRows) return;
    if (!enabled) { setLinkCrownAngles(false); return; }
    try {
      const matched = matchingCrownRotations(crownRotations, selectedRow);
      setCrownRotations(matched); setLinkCrownAngles(true);
      invalidateSetup(`Copied ${selectedRow} crown angles to both rows. Further angle edits update both rows.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const changeCrownAngles = (row: Row, edit: CrownAngleEdit): string | null => {
    if (poseLocked) return "Reset to unworn geometry before editing the setup.";
    const index = row === "upper" ? 0 : 1, reference = crownReferences?.[index];
    if (!reference) return "A long axis could not be measured for this crown.";
    try {
      const rotation = crownRotationForEdit(reference, crownRotations[index], row === "upper" ? upperPose.rotation : lowerPose.rotation, row, edit);
      const error = changeCrownRotation(row, rotation);
      if (error) return error;
      stopSetupTools(); setSetupTarget(`${row}-crown`); setCrownEditing(true); setCrownGizmoMode(edit.angle);
      return null;
    } catch (cause) { return cause instanceof Error ? cause.message : String(cause); }
  };
  const changeCrownPitch = (value: number) => {
    if (poseLocked || !sourceCrownRows) return;
    setCrownPitch(value);
    invalidateSetup("Tooth spacing updated.");
  };
  const restoreSetup = async (file: File) => {
    if (poseLocked) return;
    setBusy(true); setError("");
    try {
      const report = JSON.parse(await file.text()) as { setup?: { upper?: { translation?: unknown; rotationDegrees?: unknown }; lower?: { translation?: unknown; rotationDegrees?: unknown }; crowns?: { rotationsDegrees?: unknown; pitch?: unknown; linkAngles?: unknown; yawConvention?: unknown } } } | null;
      const pose = { translation: report?.setup?.upper?.translation, rotation: report?.setup?.upper?.rotationDegrees };
      if (!isValidUpperSetupPose(pose)) throw new Error("This JSON does not contain a valid exported upper-row setup pose.");
      const lower = report?.setup?.lower ? { translation: report.setup.lower.translation, rotation: report.setup.lower.rotationDegrees } : identityUpperSetupPose();
      if (!isValidUpperSetupPose(lower)) throw new Error("This JSON does not contain a valid lower-row setup pose.");
      const rotations = report?.setup?.crowns?.rotationsDegrees ?? identityCrownRotations();
      if (report?.setup?.crowns && !crownRows) throw new Error("Load the single-crown arrays before restoring this crown setup.");
      if (!Array.isArray(rotations) || rotations.length !== 2 || !rotations.every(rotation => isValidUpperSetupPose({ translation: [0, 0, 0], rotation }))) throw new Error("This JSON does not contain valid crown rotations.");
      const restoredPitch = report?.setup?.crowns?.pitch ?? (sourceCrownRows ? crownRowPitch(sourceCrownRows[0]) : 27);
      if (typeof restoredPitch !== "number" || !Number.isFinite(restoredPitch) || restoredPitch <= 0 || restoredPitch > 1e6) throw new Error("This JSON does not contain valid tooth spacing.");
      const savedLink = report?.setup?.crowns?.linkAngles ?? false;
      if (typeof savedLink !== "boolean") throw new Error("The saved crown-angle link must be true or false.");
      // Old reports linked the source-frame twist with opposite upper/lower
      // signs. Keep their exact poses instead of moving teeth on import.
      const restoredLink = savedLink && report?.setup?.crowns?.yawConvention === "upright-edge-aligned-v1";
      const restoredRotations = restoredLink ? matchingCrownRotations(rotations as [Rotation, Rotation], "upper", [pose.rotation, lower.rotation]) : rotations as [Rotation, Rotation];
      const restored = restoreRunSettings(report, { mode: "geometric", spacing, unit, autoOpen, startingGap: autoSeat ? startingGap : null, contactSpread, chipThickness, slidingWear,
        reducedFood, reducedFoodCenter, reducedBundleVariation, reducedFoodMaterial, reducedFoodLaw, foodContactResolution,
        slidingBiteTarget: repeatedSliding ? slidingBiteCount : undefined, slidingForce, headOnWear, foodWafer,
        upperWearShare: share / 100, increment: step, stopMode, stopDistance: depth, jawMotion,
        targetPullDistance: pullTarget, pullIncrement: pullDistance, vegetation: vegetationEnabled ? vegetationSettings : null });
      // No state changes until poses AND all saved run settings are valid.
      setUpperPose({ translation: [...pose.translation], rotation: [...pose.rotation] });
      setLowerPose({ translation: [...lower.translation], rotation: [...lower.rotation] });
      setCrownRotations(restoredRotations); setLinkCrownAngles(restoredLink);
      setCrownPitch(restoredPitch);
      if (restored) {
        setSpacing(restored.spacing); setUnit(restored.unit); setAutoOpen(restored.autoOpen);
        setAutoSeat(restored.startingGap != null); if (restored.startingGap != null) setStartingGap(restored.startingGap);
        if (restored.jawMotion === "hinge") setHingeContactSpread(restored.contactSpread);
        else setLinearContactSpread(restored.contactSpread);
        setChipThickness(restored.chipThickness); setShare(restored.upperWearShare * 100);
        setSlidingWear(restored.slidingWear);
        setRepeatSliding(!restored.slidingWear || restored.slidingBiteTarget !== undefined);
        setSlidingBiteCount(restored.slidingBiteTarget ?? defaultSlidingBiteCount);
        const load = restored.slidingForce;
        const scale = modelMmPerUnit(restored.unit);
        if (load?.targetTorque !== undefined && scale) {
          setBiteStop("torque"); setTorqueNm(load.targetTorque * scale / 1000);
          setPairStiffness(load.contactStiffness / scale ** 3);
          setTorqueReferenceMPa(restored.headOnWear
            ? (restored.headOnWear.referencePressure ?? DEFAULT_HEAD_ON_REFERENCE_PRESSURE) / scale ** 2 : DEFAULT_HEAD_ON_REFERENCE_PRESSURE);
        } else if (load?.targetForce !== undefined) {
          setBiteStop("force"); setForceStop({ targetForce: load.targetForce, contactStiffness: load.contactStiffness });
        } else setBiteStop("indentation");
        setHeadOnEnabled(!!restored.headOnWear);
        setReducedFood(restored.reducedFood); setReducedFoodCenter(restored.reducedFoodCenter);
        setReducedBundleVariation(normalizeBundleVariation(restored.reducedBundleVariation));
        setReducedFoodMaterial(normalizeReducedFoodMaterial(restored.reducedFoodMaterial));
        setReducedFoodLaw(normalizeReducedFoodLaw(restored.reducedFoodLaw));
        setFoodContactResolution(normalizeFoodContactResolution(restored.foodContactResolution));
        setContactMetric("off");
        setWaferMode(restored.foodWafer ? restored.foodWafer.abrasionCoefficient === 0 ? "soft" : "mild" : "off");
        setWaferSettings(restored.foodWafer ? { ...restored.foodWafer,
          abrasionCoefficient: restored.foodWafer.abrasionCoefficient || DEFAULT_FOOD_WAFER.abrasionCoefficient } : newWaferSettings);
        setHeadOnPercent(100 * (restored.headOnWear?.recessionFraction ?? DEFAULT_HEAD_ON_RECESSION_FRACTION));
        setReferencePressure(restored.headOnWear?.referencePressure ?? DEFAULT_HEAD_ON_REFERENCE_PRESSURE);
        setStep(restored.increment); setStopMode(restored.stopMode); setDepth(restored.stopDistance); setJawMotion(restored.jawMotion);
        if (restored.hinge) {
          setHingeDistance(restored.hinge.distance);
          setHingeOffset(restored.hinge.offset);
        }
        setPullTarget(restored.targetPullDistance); setPullDistance(restored.pullIncrement);
        const v = restored.vegetation;
        setVegetationEnabled(v !== null);
        if (v) {
          setVegetationDirection(v.direction); setVegetationCenterY(v.centerY); setVegetationThickness(v.thickness);
          setAbrasionRate(v.abrasionRate); setPullPerClosure(v.pullPerClosure); setVegetationPathMode(v.pathMode ?? "straight");
          setVegetationBendReach(v.bendReach ?? 0); setVegetationStreamThickness(v.streamThickness ?? 0);
          // Preparation must not replace an imported band height with its suggestion.
          initializeVegetationBand.current = false;
        }
      }
      stopSetupTools(); pendingAngleLink.current = null;
      invalidateSetup(`Restored row poses, crown tilts and tooth spacing${restored ? ", plus saved simulation mode, grid and wear settings (including the stopping point)" : "; this older JSON contains no run settings"}.${savedLink && !restoredLink ? " Angle linking was turned off to preserve poses from the older yaw convention; enable it to match the new angles." : ""} Prepare the grid to start from unworn geometry; previous closure and wear are not resumed.`);
    } catch (cause) {
      setError(cause instanceof SyntaxError ? "Choose a valid run-settings JSON file." : cause instanceof Error ? cause.message : String(cause));
    } finally { setBusy(false); }
  };
  const editSetup = (mode: "translate" | "rotate", target: SetupTarget = setupTarget) => {
    if (poseLocked) return;
    showPanel("setup");
    stopSetupTools(); setSetupTarget(target);
    // Return to the raw setup pose before showing the handles. An automatic
    // opening belongs to preparation, never to the user's rigid transform.
    if (surfaces) invalidateSetup("Setup preview. Prepare the wear grid to apply the edited geometry.");
    if (target.endsWith("-crown")) { if (crownRows) setCrownEditing(true); }
    else (target === "upper" ? setUpperPoseMode : setLowerPoseMode)(mode);
  };
  const selectCrown = (row: Row, index: number) => {
    if (poseLocked || !crownRows) return;
    setSelectedCrowns(current => row === "upper" ? [index, current[1]] : [current[0], index]);
    editSetup("rotate", `${row}-crown`);
  };
  const advance = (continuous: boolean) => {
    if (!snapshot || !validRun || dirty || complete || locked) return;
    const request = nextGeometricWearRequest(snapshot, settings.current, continuous);
    if (!request) return;
    setError(""); hingePausePending.current = false; run.current = continuous; setRunning(continuous); setBusy(true);
    stopSetupTools();
    post(request);
  };
  const contactJump = () => {
    setBusy(true); setError("");
    post({ type: "advance", target: Math.min(target, first), share: share / 100, vegetation: settings.current.vegetation });
  };
  const pullVegetation = () => {
    if (!snapshot || dirty || locked || !translationalGrid || !vegetationEnabled || !validVegetation || !Number.isFinite(pullDistance) || pullDistance <= 0) return;
    manualPullPending.current = true;
    setBusy(true); setError(""); setStatus("Pulling abrasive vegetation through the current pose…");
    post({ type: "vegetation", distance: pullDistance, settings: vegetationSettings });
  };
  const changeCompute = (preference: ComputePreference) => {
    if (locked || traceLoading || compute.backend === "initializing") return;
    setComputeSwitching(true);
    setCompute(current => ({ ...current, preference }));
    post({ type: "compute", preference });
  };
  const selectSlidingWear = (enabled: boolean, motion: JawMotion) => {
    setSlidingWear(enabled);
    if (!enabled) return;
    if (motion === "hinge") setHingeContactSpread(0);
    else {
      setLinearContactSpread(0); setChipThickness(0); setVegetationEnabled(false);
    }
  };
  const changeJawMotion = (next: JawMotion) => {
    if (locked || next === jawMotion || next === "fixed" && (chipThickness > 0 || (snapshot?.chipThickness ?? 0) > 0)) return;
    setJawMotion(next); setError("");
    if (next !== "hinge" && biteStop === "torque") setBiteStop("indentation");
    const changingGrid = next === "hinge" || hinged || next === "fixed" && (slidingWear || snapshot?.slidingWear);
    if (slidingWear) selectSlidingWear(next !== "fixed", next);
    if (changingGrid) {
      invalidateSetup("Prepare the grid for the new closure path. The run starts from the unworn setup.");
      setFitKey(key => key + 1);
    }
    if (next === "fixed") {
      setVegetationEnabled(true);
      // A completed closure run may already have pulled more than the default
      // target. Offer another block of travel when switching to held wear.
      if (!Number.isFinite(pullTarget) || pullTarget <= cumulativePull) {
        setPullTarget(cumulativePull + (Number.isFinite(pullDistance) && pullDistance > 0 ? pullDistance * 10 : 250));
      }
    }
    if (!changingGrid) setStatus(next === "fixed" ? "Jaw held at the current pose. Set the total vegetation pull distance, then run."
      : "Closure wear selected. Continue closing from the current pose.");
  };
  function selectFoodModel(next: "standard" | "bundle" | "dry") {
    if (locked || setupStarted) return;
    setContactMetric("off"); setContactPick(null); setMotionFraction(null);
    setReducedFood(next === "standard" ? undefined : next);
    if (next === "standard") {
      if (foodContactResolution === "refined") {
        setFoodContactResolution("standard");
        invalidateSetup("Rebuild the standard grid after leaving refined food contact.");
      }
      return;
    }
    setJawMotion("hinge"); selectSlidingWear(true,"hinge"); setRepeatSliding(true);
    setBiteStop("torque"); setWaferMode("off"); setHeadOnEnabled(false); setShare(50);
    setChipThickness(0); setVegetationEnabled(false);
    if (!hinged || !snapshot?.slidingWear || !!snapshot.contactSpread) {
      invalidateSetup("Prepare a hinged sliding-wear grid for the leaf-bundle comparison.");
    }
  }
  function showPanel(next: "run" | "setup" | "display") {
    if (next !== panel) { setMotionFraction(null); stopSetupTools(); }
    setPanel(next);
    if (window.matchMedia("(max-width: 800px)").matches) rail.current?.scrollIntoView({ block: "start" });
    else rail.current?.scrollTo({ top: 0 });
  }
  const exportSetup = (row: Row) => {
    if (!original || locked) return;
    const index = row === "upper" ? 0 : 1;
    stopSetupTools(); setError(""); setProgress(0); setSetupExportBusy(true);
    setStatus(`Building full-resolution ${row} setup…`);
    try {
      const instance = new Worker(new URL("./setupExport.worker.ts", import.meta.url), { type: "module" });
      setupExportWorker.current = instance;
      const finish = () => { instance.terminate(); if (setupExportWorker.current === instance) setupExportWorker.current = undefined; setSetupExportBusy(false); };
      instance.onerror = event => { finish(); setError(event.message || "The setup exporter could not run."); setStatus("Setup export failed."); };
      instance.onmessage = (event: MessageEvent<SetupExportResponse>) => {
        const message = event.data;
        if (message.type === "progress") { setStatus(message.message); setProgress(message.fraction); }
        else if (message.type === "error") { finish(); setError(message.message); setStatus("Setup export failed."); }
        else {
          download(message.buffer, message.filename, "application/octet-stream"); finish(); setProgress(1);
          setStatus(`Exported full-resolution ${row} setup: ${format(message.triangles, 0)} triangles in ${format(message.seconds, 1)} s.`);
        }
      };
      // Clone the source into a short-lived worker; never detach the visible mesh or the wear solver's data.
      instance.postMessage({ source: original[index], row, layout: crownRows?.[index], rotation: crownRotations[index],
        pose: index === 0 ? upperPose : lowerPose, pivot: index === 0 ? upperPivot : lowerPivot,
        count: setupExportCounts[index], baseHeight: setupExportHeights[index], format: setupExportFormat } satisfies SetupExportRequest);
    } catch (cause) {
      setupExportWorker.current?.terminate(); setupExportWorker.current = undefined; setSetupExportBusy(false);
      setError(cause instanceof Error ? cause.message : "Setup export failed.");
    }
  };
  const cancelSetupExport = () => {
    setupExportWorker.current?.terminate(); setupExportWorker.current = undefined; setSetupExportBusy(false); setProgress(0); setStatus("Setup export cancelled.");
  };

  const exportReport = () => {
    if (materialError) { setError(materialError); return; }
    const foodModelDescription=reducedFoodLaw==="effective"
      ? "Fresh food each bite. A local compression/damage law progressively releases load-bearing support. Food abrasion uses each row's loaded irreversible sliding; direct tooth wear uses the existing contact law. Released support is an effective off-contact reservoir, not resolved fragment escape. Food properties and release work are provisional, not calibrated to a plant bundle."
      : "Fresh leaf bundle each bite. Local compression, tensile strips and irreversible sliding contribute food-mediated wear; exposed tooth contact contributes direct wear. Fragments are retained after tearing. Fragment escape, finite material supply during leaf pull-through, and continuation past an intact-food pinch remain unresolved. Incomplete bites commit no wear.";
    download(JSON.stringify({ application: "Toothwear Studio", usageNotice, version: 21, mode: "geometric", chippingModel: "contact-seeded-axis-width-cap-trimming-v1", vegetationModel: "continuous-finite-bundle-sliding-v3", foodTransportModel: reducedFood === "bundle" ? reducedFoodLaw==="effective"?"effective-contact-release-v1":"retained-fragments-v1" : undefined, model: reducedFood ? (reducedFood === "bundle" ? foodModelDescription : "Matched simplified-bite dry control. The direct contact law, hinge and stopping rules are shared with the food model.") : snapshot?.slidingWear ? `Permanent tooth wear depends on relative travel tangent to the opposing surfaces and a local pressure proxy derived from elastic indentation. ${repeatedSliding ? "Each bite closes to its target or contact limit, then reopens to the prepared pose. Sliding wear accumulates during both portions while contact remains loaded." : "A single closing stroke ends at its target or contact limit."} The removed volumes and exported meshes record permanent wear.`
      : hinged ? `Geometric mutual wear along concentric closing arcs about the transverse jaw joint. ${gaussianPrepared ? "Gaussian weights spread wear to neighboring arcs within three sigma in radius and transverse distance when opposing material overlaps in angle. Direct overlap on each arc is also resolved." : "Wear occurs at direct contact along each arc."} The stopping reference and contact area use direct same-arc contact.`
      : `Geometric mutual contact wear. Contact spread sigma ${(snapshot?.contactSpread ?? 0) > 0 ? "enables normalized Gaussian-weighted neighboring grid-cell contact with a vertical-contact check; direct local overlap is still resolved" : "is zero, preserving exact same-cell contact"}. Contact spread is a geometric approximation, not contact pressure. Continuous fractional vegetation recession follows complete straight or bounded flexible sliding routes. Stream thickness is plant-bundle diameter; bundles can slide against multiple teeth and both rows at once. Total volume loss is geometric; the contact/vegetation split is estimated within each integration interval. No calibrated branch mechanics, forces, or biological wear rates.`,
      exportedAt: new Date().toISOString(), units: unit === "u" ? "native model units (unspecified)" : unit,
      slidingWearModel: snapshot?.slidingWear ? {
        pressureLength: SLIDING_PRESSURE_LENGTH, maximumNormalIndentation: slidingForce ? undefined : SLIDING_DEFLECTION_LIMIT,
        biteForceRule: reducedFood ? "Reopen when direct contact and any food resistance reach the one-sided hinge torque, or at the maximum closure. A food/contact representation limit stops the run without committing wear or counting the incomplete bite; previously completed bite wear is retained."
          : torqueSelected ? "Reopen at the first of the target one-sided resisting moment about the hinge, maximum closure, or available layer thickness. Tooth contact and any food wafer share the moment. Torque in the solver and bite history is N × scan length unit."
          : slidingForce ? "Reopen at the first of summed normal contact force, maximum closure, or available layer thickness. Each contacting pair contributes its normal stiffness × elastic normal indentation × contact surface area once." : undefined,
        hingeLoad: torqueSelected ? { targetNm: torqueNm, stiffnessNPerMm3: pairStiffness,
          referenceTorqueNm: DEFAULT_HINGE_TORQUE_NM, bilateralAnteriorForceRangeN: ANTERIOR_BILATERAL_FORCE_N, assumedSideShare: 0.5, estimatedAdultAnteriorLeverMm: ADULT_ANTERIOR_LEVER_MM, torqueSource: TORQUE_SOURCE,
          referenceStiffnessNPerMm3: DEFAULT_PAIR_STIFFNESS, pigApparentModulusMPa: 944, assumedSupportLengthPerToothMm: 10, stiffnessSource: STIFFNESS_SOURCE } : undefined,
        stiffnessUnits: slidingForce ? `N/${unit}³` : undefined,
        foodWaferModel: foodWafer ? {
          version: FOOD_WAFER_MODEL_VERSION,
          motion: foodWafer.motion ?? "shared",
          model: foodWafer.motion === "lower-carried"
            ? "A fresh sheet rides up on the lower crowns and engages local upper faces. Food pressure shares the resisting hinge torque with tooth contact. Relative travel of supported food along each row determines its abrasion."
            : "Nearby opposing surfaces support a fresh sheet each bite. Support tapers with lateral distance. Local pressure peaks at half compression and falls to zero at tear. Food and teeth share the resisting hinge torque. After reopening, loaded sliding recedes the exposed enamel surface.",
          lengthUnit: "mm", yieldPressureUnit: "MPa", abrasionCoefficientUnit: "MPa^-1",
          calibrated: false,
          assumptions: "The default 0.4 MPa is an applied pressure used in leaf compression experiments. Food layer thickness, support span, the pressure peak at half compression, food slip and the enamel wear coefficient are scenario choices. Simulated bites have no calibrated biological duration.",
          sources: FOOD_WAFER_SOURCES,
        } : undefined,
        contactNormal: "Local opposing-surface slopes with individual tooth-surface and source triangle estimates at the edges of a contact patch.",
        contactSampling: reducedFood ? {resolution:foodContactResolution,baseSpacing:spacing,effectiveSpacing:grid?.spacing,
          subdivision:foodContactResolution==="refined"?2:1,
          method:foodContactResolution==="refined"
            ? "Persistent 2 by 2 material columns within each base cell, sampled from the original configured triangles. Each child preserves all solid intervals and its own contact, food coverage and wear history. No parent-height averaging or final-mesh smoothing. The complete footprint is refined; each child still uses point sampling."
            : "One circular sampling path per grid cell, preserving all solid intervals along the hinge arc."} : undefined,
        foodBundlePlacement: reducedFood === "bundle" ? {
          model: BUNDLE_PLACEMENT_MODEL, ...reducedBundleVariation, maximumJitter: BUNDLE_JITTER,
          sequence: "Zero-based bite index plus seed selects the three fresh leaf positions and headings. Preview does not advance this sequence. Settings import restarts from bite 1; it does not resume a simulation checkpoint.",
        } : undefined,
        foodMaterial: reducedFood === "bundle" ? {
          ...reducedFoodMaterial, calibrated: false,
          wearLaw: "Food wear volume = abrasionCoefficientMm2PerN × integral(normal force × relative sliding distance). Both rows use the same coefficient and their own loaded sliding exposure.",
          foodLaw:reducedFoodLaw,
          units: { effectiveReleaseWorkMPa:"N·mm/mm³",abrasionCoefficientMm2PerN: "mm²/N", tearEnergyNPerMm: "N/mm", tearStrengthMPa: "MPa", membraneModulusMPa: "MPa", compressionModulusMPa: "MPa", friction: "dimensionless", leafThicknessMm: "mm", crushYieldMPa: "MPa", crushHardeningMPa: "MPa", maxPlasticStrain: "fraction", minimumThicknessFraction: "fraction" },
        } : undefined,
        effectiveFoodContact:reducedFood==="bundle"&&reducedFoodLaw==="effective"?{
          model:"local-compression-contact-release-v1",workDensityMPa:reducedFoodMaterial.effectiveReleaseWorkMPa,
          workDensityDefinition:"Nominal normal loading work per initial food volume for complete release in flat frictionless compression. Inclined frictional contacts also exchange shear work; this parameter is not their total dissipated work.",
          method:"Physical food stiffness, a common irreversible damage factor on force-balanced normal/shear half-patches, Coulomb sliding, and work-limited effective release. No tensile ribbons or resolved fragment motion. Normal loading work uses bounded constitutive quadrature; the reported balance does not alone establish convergence or biological accuracy.",
          peakCompressionFraction:reducedFoodMaterial.crushYieldMPa/reducedFoodMaterial.compressionModulusMPa,
          releaseCompressionFraction:2*reducedFoodMaterial.effectiveReleaseWorkMPa/reducedFoodMaterial.crushYieldMPa,
          calibration:"Provisional effective parameters. Tensile tear energy, tensile modulus, crush hardening, permanent plastic strain and residual thickness parameters are inactive in this law."
        }:undefined,
        foodConnectivity: reducedFood === "bundle"&&reducedFoodLaw==="connected" ? {
          model: "neighbor-pinch-routes-v1",
          method: "Food connections between neighboring pinch sites follow collision-checked routes around tooth flanks. Clear routes carry tensile resistance with grip-limited pull-through and cohesive tearing. If a required route or packed food configuration cannot be represented, the incomplete bite is rejected and adds no wear. That numerical limit does not itself imply physical tearing, escape, or a jam. The preview preferentially samples complete clear paths, preserving every bend rather than drawing shortcuts through teeth. Initial leaf outlines are only a placement guide.",
          limitation: "Tensile coupling runs along the tooth row. Routes are taut in the developed hinge chart and use uniform tension. Frictional tension redistribution around bends, inter-leaf friction, full sheet deformation and global cloth equilibrium are not resolved.",
        } : undefined,
        foodSurfaceReconstruction: reducedFood === "bundle" ? {
          version: "connected-cap-upwind-v1",
          method: "Food contact uses original scan slopes in unworn neighborhoods. Worn neighborhoods use current connected cap heights with a one-sided Godunov erosion stencil, preventing opposite flanks of a protrusion from canceling. Open material boundaries use their available one-sided slope. These slopes affect loading, friction and abrasion; no height smoothing or extra wear dose is applied.",
        } : undefined,
        stroke: repeatedSliding ? "Close and reopen fully, retaining permanent wear from loaded sliding in either direction." : "Close to the requested endpoint or local contact limit.",
        wearLaw: "Combined normal recession per unit of tangential travel equals the current normal indentation divided by the pressure length. Both lengths use native model units.",
        headOnWearLaw: headOnWear ? "Experimental cyclic contact fatigue. Each loaded bite contributes (peak local pressure / reference pressure)², weighted by max(0, 1 − (tangential fraction / 0.25)²). At least two loaded cycles and one accumulated reference-equivalent cycle are needed before additional exposure drives surface recession. The wear fraction converts that additional exposure to normal recession using the reference indentation (reference pressure / stiffness) and the row's wear share." : undefined,
      } : undefined,
      sources: info, grid, movement: hinged
        ? "The lower rotates about a world Z axis behind the posterior lower tooth. The upper stays fixed. Closure and the initial opening are signed arc distances at the rear reference radius. Exported worn meshes include the final pose."
        : fixedJaw ? "Vegetation-only run: both toothrows remain at the current assembly pose. Vegetation slides and abrades exposed surfaces without advancing closure. Any earlier closure/contact wear remains in the history. Exported PLYs include setup poses, initial opening, and the held closure." : "Both row setup poses and any local crown tilts are applied before sampling. During closure the upper translates along world -Y; lower stays fixed. Exported PLYs include setup poses, initial opening, and final closure.",
      setup: { upper: { translation: upperPose.translation, rotationDegrees: upperPose.rotation, pivot: upperPivot,
        rotationOrder: "world X, then Y, then Z about the source bounding-box center; translation applied afterward" },
        lower: { translation: lowerPose.translation, rotationDegrees: lowerPose.rotation, pivot: lowerPivot, rotationOrder: "world X, then Y, then Z about the source bounding-box center; translation applied afterward" },
        crowns: crownRows ? { countPerRow: 6, pitch: crownPitch, spacingCheck: currentCrownCheck, rotationsDegrees: crownRotations, linkAngles: linkCrownAngles, yawConvention: "upright-edge-aligned-v1", centers: crownRows.map(row => row.centers), sourcePivots: crownRows.map(row => row.sourcePivot),
          rotationOrder: "row-local X, then Y, then Z about each crown center; the same rotation applies to each of the six crowns before the whole-row pose; bases follow only the whole-row pose",
          orientationReadout: { method: "Unworn source section-area centers at 20% and 80% crown height. Pitch = along-row projection, roll = across-row projection, 90 degrees perpendicular to fixed world XZ occlusal plane. Row directions follow the projected row X axis. axialYaw = source-axis swing-twist angle calibrated to edge alignment with the projected jawline when pitch and roll are both 90 degrees. Positive spin is about -L for uppers and +L for lowers, the same spatial direction when upright. Crown tilts preserve this calibrated twist; whole-row tilts update its reference. edgeYaw = separate current top-view cutting-edge heading from a middle-section width chord, distinct from axial yaw and multi-section matrix scoring. All are independent of closure and wear.", sourceReferences: crownReferences, anglesDegrees: crownInclinations } } : null },
      settings: { spacing, autoOpen, startingGap: autoSeat ? startingGap : null, jawMotion, slidingWear: snapshot?.slidingWear ?? false,
          slidingBiteTarget: repeatedSliding ? slidingBiteCount : undefined, slidingForce, headOnWear, foodWafer, reducedFood, reducedFoodCenter, reducedBundleVariation, reducedFoodMaterial,reducedFoodLaw,
          foodContactResolution:reducedFood?foodContactResolution:"standard",
          hinge: hinged ? { distance: hingeDistance, offset: hingeOffset, ...hingeFrame } : undefined,
          targetPullDistance: pullTarget, pullIncrement: pullDistance, heldClosure: fixedJaw ? closure : null, contactSpread: snapshot?.contactSpread ?? 0, chipThickness: snapshot?.chipThickness ?? 0, upperWearShare: share / 100, increment: step, stopMode, stopDistance: depth, targetClosure: target, vegetation: hinged ? null : snapshot?.vegetation.settings ?? (vegetationEnabled ? vegetationSettings : null) },
      compute: { ...compute, latestFrameTimings: timings }, snapshot, cycle: null, warnings, history }, null, 2), "toothwear-run.json", "application/json");
  };
  const progressTarget = repeatedSliding ? slidingBiteCount : fixedJaw ? pullTarget : target;
  const progressValue = repeatedSliding ? slidingBitesDone : fixedJaw ? cumulativePull : closure;
  const percent = snapshot && Number.isFinite(progressTarget) && progressTarget > 0 ? Math.min(100, progressValue / progressTarget * 100) : 0;
  const canAdvance = !!snapshot && !dirty && !complete && validRun && !locked;
  const progressLabel = running ? "RUNNING" : lastReduced?.foodRoutingLimited ? "MODEL LIMIT"
    : repeatedSliding && complete && lastSlidingBite?.stalled ? "NO FURTHER WEAR"
    : !repeatedSliding && snapshot?.slidingLoadLimited ? "CONTACT LIMIT REACHED"
    : (fixedJaw || foodWafer || reducedFood === "bundle" ? noMaterial : snapshot?.materialExhausted) ? "MATERIAL EXHAUSTED"
    : complete ? "STOPPING POINT REACHED" : snapshot ? "READY TO ADVANCE" : "SESSION PROGRESS";
  const setupExportControls = (
    <details className="wear-options wear-setup-export">
      <summary>Export unworn setup</summary>
      <p className="wear-note">Save the aligned source triangles at full resolution before seating and wear.</p>
      <label className="wear-field"><span>Setup file format</span><select disabled={locked} value={setupExportFormat} onChange={event => setSetupExportFormat(event.target.value as SetupExportFormat)}><option value="stl">Binary STL</option><option value="ply">Binary PLY · smaller indexed file</option></select></label>
      {crownRows ? <>
        {(["upper", "lower"] as const).map((row, index) => <div className="wear-setup-export-row" key={row}>
          <NumberField label={`${row === "upper" ? "Upper" : "Lower"} teeth on export`} value={setupExportCounts[index]} suffix="teeth" min={1} max={32} step="1" disabled={locked} onChange={value => setSetupExportCounts(current => { const next: [number, number] = [...current]; next[index] = value; return next; })} />
          <NumberField label={`${row === "upper" ? "Upper" : "Lower"} base height on export`} value={setupExportHeights[index]} suffix={unit} min={0} max={1e6} step="any" disabled={locked} onChange={value => setSetupExportHeights(current => { const next: [number, number] = [...current]; next[index] = value; return next; })} />
        </div>)}
        <p className="wear-note">These settings apply to the exported array. The supporting face of the base stays in place. The base expands to support tilted roots, and roots that extend beyond its back are trimmed and capped. Set base height to 0 for complete crowns without a base.</p>
      </> : <p className="wear-note">To adjust tooth count or base height, load the single-crown arrays. Complete imported rows retain their existing teeth and base.</p>}
      <div className="wear-export-buttons">{(["upper", "lower"] as const).map((row, index) => <button key={row} className="wear-secondary" disabled={!original || locked || !isValidUpperSetupPose(index === 0 ? upperPose : lowerPose) || !!crownRows && (!validCrownPitch || !Number.isInteger(setupExportCounts[index]) || setupExportCounts[index] < 1 || setupExportCounts[index] > 32 || !Number.isFinite(setupExportHeights[index]) || setupExportHeights[index] < 0 || setupExportHeights[index] > 1e6)} onClick={() => exportSetup(row)}><ArrowDownToLine size={14} />{row === "upper" ? "Upper" : "Lower"} setup {setupExportFormat.toUpperCase()}</button>)}</div>
      {setupExportBusy && <button className="wear-text-button" onClick={cancelSetupExport}>Cancel setup export</button>}
    </details>
  );
  const spreadControl = <>
    <NumberField label="Gaussian contact spread σ" value={contactSpread} min={0} max={maxContactSpread} step="any" suffix={unit}
      disabled={locked} onChange={value => {
        if (hinged) setHingeContactSpread(value);
        else setLinearContactSpread(value);
        setDirty(true); setStatus("Prepare the wear grid to apply the contact spread. This starts from unworn geometry.");
      }} />
    <p className="wear-note">{hinged
      ? "At 0, wear comes from direct contact on each closing arc. Positive σ also weights contact on neighboring arcs within 3σ in the radial and transverse directions."
      : "At 0, wear comes from direct contact in each cell. Positive σ also weights neighboring cells within 3σ in the X–Z plane."} Try one grid pitch ({format(spacing, 3)} {unit}) for a small footprint. Rebuild the grid after changing σ.</p>
    {!validContactSpread && <p className="wear-warning">Enter a finite spread from 0 to {format(maxContactSpread, 4)} {unit}.</p>}
  </>;
  const canPull = !!snapshot && !dirty && !locked && translationalGrid && vegetationEnabled && validVegetation && Number.isFinite(pullDistance) && pullDistance > 0
    && !!surfaces?.some(surface => surface.positions.length > 0);
  const gpuStages = hinged || slidingWear ? (compute.meshBackend === "gpu" ? ["surface generation"] : [])
    : ["routing", ...(compute.contactBackend === "gpu" ? ["sliding contacts"] : []), ...(compute.materialBackend === "gpu" ? ["vegetation removal"] : []), ...(compute.meshBackend === "gpu" ? ["surface generation"] : [])];
  const cpuStages = reducedFood ? ["WebAssembly bite solver", "wear commitment and cap updates", ...(compute.meshBackend === "gpu" ? [] : ["surface generation"])]
    : slidingWear ? ["contact indentation & tooth sliding wear", ...(compute.meshBackend === "gpu" ? [] : ["surface generation"])]
    : hinged ? ["arc sampling, contact wear & curved mesh output", ...(compute.meshBackend === "gpu" ? [] : ["surface generation"])]
    : [fixedJaw ? "run bookkeeping" : (snapshot?.contactSpread ?? 0) > 0 ? "geometric tooth contact" : "exact tooth contact", ...(compute.contactBackend === "gpu" ? [] : ["sliding contacts"]), ...(compute.materialBackend === "gpu" ? [] : ["vegetation removal"]), ...(compute.meshBackend === "gpu" ? [] : ["surface generation"])];

  return (
    <div className="wear-app">
      <header className="wear-header">
        <div className="wear-brand"><span className="wear-brand-mark"><Layers3 size={23} /></span><div><h1>Toothwear <span>Studio</span></h1><p className="wear-usage-notice" role="note" title={usageNotice}>Experimental · not for research use</p></div></div>
        <div className="wear-header-right">
          </div>
      </header>
      <main className="wear-workspace">
        <section className="wear-stage" aria-label="Toothrow visualization">
          <WearViewport upper={(surfaces ?? original)?.[0] ?? null} lower={(surfaces ?? original)?.[1] ?? null}
            originalUpper={original?.[0]} originalLower={original?.[1]}
            upperPose={upperPreviewPose.current} upperPivot={upperPivot} upperPoseBaked={!!surfaces}
            upperPoseMode={upperPoseMode} upperPoseEditable={positioningRows && !poseLocked} onUpperPoseChange={changeUpperPose}
            lowerPose={lowerPose} lowerPivot={lowerPivot} lowerPoseBaked={!!surfaces}
            lowerPoseMode={lowerPoseMode} lowerPoseEditable={positioningRows && !poseLocked} onLowerPoseChange={changeLowerPose}
            crownArrays={crownArrays}
            crownEdit={crownEditing && crownRows && eachCrownTarget ? { row: selectedRow, index: selectedCrowns[selectedRowIndex], rotation: crownRotations[selectedRowIndex], mode: toothAxisReference ? crownGizmoMode : "free", reference: toothAxisReference ?? undefined } : undefined}
            toothAxes={showToothAxes && toothAxisReference ? { row: selectedRow, index: selectedCrowns[selectedRowIndex], reference: toothAxisReference } : undefined}
            onCrownSelect={selectCrown} onCrownRotationChange={changeCrownRotation} onCrownRotationError={setError}
            hinge={hingeOrigin && rearPoint ? { origin: hingeOrigin, axis: [0, 0, 1], visible: showHinge, rearPoint } : undefined}
            upperOffsetY={hinged ? 0 : -closure} originalUpperOffsetY={hinged ? 0 : (snapshot?.initialOpening ?? 0) - closure}
            lowerHingeAngle={hinged && surfaces ? hingeFrame?.angleDegrees : undefined}
            hingeMotionPreviewAngle={bundlePose?.angleDegrees ?? waferAngle ?? (viewingMotion && previewPose ? previewPose.angleDegrees : lastReduced && hingeFrame && snapshot
              ? (lastReduced.initialClosureMm - snapshot.initialOpening) / hingeFrame.referenceRadius * 180 / Math.PI : undefined)}
            reducedFoodPreview={activeBundle} reducedFoodFrame={bundleFrame}
            showFoodBundle={showFoodBundle} showFoodStrips={showFoodStrips} foodXray={foodXray}
            waferPreview={activeWafer} waferPreviewTravel={waferTravel} waferPreviewPhase={waferProgress > 0.5 ? "opening" : "closing"}
            onWaferSeek={progress => { setWaferProgress(progress); setWaferJump(key => key + 1); }}
            showUpper={showUpper} showLower={showLower} showOriginal={showOriginal && !!surfaces} view={view} fitKey={fitKey}
            shading={shading} lightAngle={lightAngle} cavityStrength={cavityStrength} ambientOcclusion={ambientOcclusion}
            biteContactMap={displayedMap} biteContactMetric={contactMetric === "off" ? undefined : contactMetric}
            biteContactMaximum={contactMaximum} onBiteContactPick={setContactPick}
            vegetationTrace={translationalGrid && vegetationEnabled && !dirty ? vegetationTrace : null} showVegetationPaths={showVegetationPaths} showSlidingContacts={showSlidingContacts} vegetationXray={vegetationXray}
            vegetationStreamThickness={vegetationStreamThickness}
            vegetationBand={translationalGrid && vegetationEnabled && validVegetation ? { direction: vegetationDirection, centerY: vegetationCenterY, thickness: vegetationThickness,
              bendReach: vegetationPathMode === "flexible" ? vegetationBendReach : 0, visible: showVegetation } : undefined} />
          {original && <div className="wear-stage-top"><div className="wear-view-tabs" role="group" aria-label="Camera view">{(["front", "perspective", "side", "top"] as WearView[]).map(v => <button key={v} aria-pressed={view === v} className={view === v ? "selected" : ""} onClick={() => setView(v)}>{v === "perspective" ? "3D" : v}</button>)}</div><button className="wear-stage-button" onClick={() => setFitKey(k => k + 1)} title="Fit toothrows to view"><Focus size={16} /> Fit view</button></div>}
          {viewingMotion && <div className="wear-motion-caption">{activeBundle ? "Leaf bundle · next bite" : activeWafer ? "Food wafer · next bite" : "Motion preview"} · {hasWornSurfaces ? "worn teeth" : preparedStroke ? "prepared teeth" : "setup teeth"}</div>}
          {original && positioningRows && !setupStarted && !viewingMotion && <div className="wear-transform-toolbar" role="group" aria-label="Toothrow setup tools">
            <select aria-label="Setup gizmo target" value={setupTarget} disabled={poseLocked} onChange={event => { const next = event.target.value as SetupTarget; editSetup(next.endsWith("-crown") ? "rotate" : "translate", next); }}>
              <option value="upper">Whole upper row</option><option value="lower">Whole lower row</option>
              {crownRows && <><option value="upper-crown">Each upper crown</option><option value="lower-crown">Each lower crown</option></>}
            </select>
            {eachCrownTarget && crownRows && <select aria-label="Crown carrying rotation gizmo" disabled={poseLocked} value={selectedCrowns[selectedRowIndex]} onChange={event => selectCrown(selectedRow, Number(event.target.value))}>{crownRows[selectedRowIndex].centers.map((_, i) => <option key={i} value={i}>Tooth {i + 1} of 6</option>)}</select>}
            {eachCrownTarget && crownRows && <select aria-label="Crown rotation ring" disabled={poseLocked} value={toothAxisReference ? crownGizmoMode : "free"} onChange={event => { setCrownGizmoMode(event.target.value as CrownGizmoMode); editSetup("rotate"); }}>
              <option value="pitch" disabled={!toothAxisReference}>Pitch · along row</option>
              <option value="roll" disabled={!toothAxisReference}>Roll · across row</option>
              <option value="yaw" disabled={!toothAxisReference}>Yaw · long axis</option>
              <option value="free">Free X/Y/Z</option>
            </select>}
            {!eachCrownTarget && <button aria-label={`Move ${selectedRow} teeth`} aria-pressed={activeSetupMode === "translate"} className={activeSetupMode === "translate" ? "selected" : ""} disabled={poseLocked} onClick={() => editSetup("translate")}><Move3d size={14} /> Move</button>}
            <button aria-label={eachCrownTarget ? `Rotate each ${selectedRow} crown` : `Rotate ${selectedRow} teeth`} aria-pressed={activeSetupMode === "rotate"} className={activeSetupMode === "rotate" ? "selected" : ""} disabled={poseLocked} onClick={() => editSetup("rotate")}><Rotate3d size={14} />{eachCrownTarget ? "Rotate each" : "Rotate"}</button>
            <button aria-label="Finish positioning" disabled={poseLocked || activeSetupMode === null} onClick={stopSetupTools}><Check size={14} /> Done</button>
          </div>}
          {positioningRows && crownRows && !setupStarted && !showToothAxes && !viewingMotion && <div className="wear-crown-hint">{eachCrownTarget ? "Choose an angle, then drag its ring. Click a crown to move the handle." : "Choose Each upper crown or Each lower crown to adjust tooth tilt."}</div>}
          {showToothAxes && !viewingMotion && <div className="wear-tooth-axis-key" role="note" aria-label="Tooth axis marker legend">
            <strong>{selectedRow === "upper" ? "Upper" : "Lower"} tooth {selectedCrowns[selectedRowIndex] + 1} · tooth-local directions</strong>
            {eachCrownTarget && <span>{!namedCrownRingAvailable ? "Ring unavailable at this pose · choose another angle or Free X/Y/Z" : crownGizmoMode === "free" ? "Free X/Y/Z rings · all angle readings may change" : `${crownGizmoMode[0].toUpperCase()}${crownGizmoMode.slice(1)} ring · same motion as its slider`}</span>}
            <span><b className="axis-x">X</b> <b className="axis-y">Y</b> <b className="axis-z">Z</b> source axes · <b className="axis-long">L</b> long axis / yaw · <b className="axis-edge">E</b> edge estimate</span>
            <details><summary>Reference frames · gray plane stays fixed in orientation</summary>
              <span>Arrows rotate with the tooth. Gray plane keeps world XZ orientation.</span>
              <span>Named crown rings match the sliders. Source X/Y/Z arrows describe the mesh; they are the rotation axes only in Free X/Y/Z mode.</span>
              <span>Pitch/roll tilt the long axis and preserve yaw. The yaw ring spins about L and preserves both tilts.</span>
              <span>Plane position is a visual guide, not a contact surface.</span>
            </details>
          </div>}
          {!original && <div className="wear-empty"><Layers3 size={36} strokeWidth={1.3} aria-hidden="true" /><h2>{busy ? "Loading tooth rows…" : "Tooth row preview"}</h2><p>{busy ? status : "Choose an example or import your meshes in Setup."}</p></div>}
          {original && <div className="wear-legend"><span><i className="upper" />Upper · {fixedJaw || hinged ? "fixed" : "moving −Y"}</span><span><i className="lower" />Lower · {hinged ? "hinged" : "fixed"}</span><span><i className="worn" />{(snapshot?.chipThickness ?? 0) > 0 ? "Contact wear + chips" : "Contact wear"}</span>{hinged && showHinge && <span><i className="hinge" />Hinge axis</span>}{translationalGrid && vegetationEnabled && <><span><i className="vegetation" />Vegetation wear</span>{showVegetationPaths && <span><i className="vegetation-path" />Computed paths</span>}{showSlidingContacts && <span><i className="sliding-contact" />Sliding now</span>}</>}</div>}
          {original && <div className="wear-stage-bottom"><span>Y ↑ <b>·</b> Drag to orbit <b>·</b> Scroll to zoom <b>·</b> Right drag to pan</span><span>{grid ? `${grid.nx} × ${grid.nz} columns · ${format(grid.spacing)} ${unit} pitch` : crownRows ? "6 upper + 6 lower" : "Row setup preview"}</span></div>}
          {displayedMap && contactMetric !== "off" && <BiteContactLegend map={displayedMap} metric={contactMetric}
            maximum={contactMaximum} unit={unit} pick={contactPick && (contactPick.row === "upper" ? showUpper : showLower) ? contactPick : null} />}
        </section>

        <aside className="wear-rail" ref={rail}>
          <nav className="wear-panel-nav" aria-label="Simulation steps">
            <button aria-current={panel === "setup" ? "step" : undefined} onClick={() => showPanel("setup")}><span aria-hidden="true">1</span> Setup{dirty && original && <i aria-label="Unprepared changes" />}</button>
            <button aria-current={panel === "run" ? "step" : undefined} onClick={() => showPanel("run")}><span aria-hidden="true">2</span> Run</button>
            <button aria-current={panel === "display" ? "step" : undefined} onClick={() => showPanel("display")}><span aria-hidden="true">3</span> Inspect</button>
          </nav>
          <section className="wear-section" hidden={panel !== "setup"}>
            <h2>{info ? "Loaded tooth rows" : "Load tooth rows"} <Upload size={15} /></h2>
            {info && <div className="wear-file-list">{info.map((row, i) => <div className="wear-file" key={i}><i className={i === 0 ? "upper" : "lower"} /><div><strong>{i === 0 ? "Upper" : "Lower"} <span>{row.name}</span></strong><small>{format(row.triangles, 0)} triangles</small></div><Check size={14} /></div>)}</div>}
            <details className="wear-options" open={info ? undefined : true}><summary>{info ? "Change tooth rows" : "Choose a starting model"}</summary>
              <p className="wear-note">Use the crown arrays to adjust individual tooth angles. Use the fixed rows to keep the teeth in their scanned positions.</p>
              <button className="wear-secondary full wear-build-crowns" disabled={locked} onClick={loadCrowns}>Use six-crown arrays <span>STL × 2</span></button>
              <button className="wear-secondary full" disabled={locked} onClick={() => load(true)}>Use fixed tooth rows <span>96 MB</span></button>
            <details className="wear-import"><summary>Import STL or PLY files</summary><div>
              <label className="wear-field"><span>Mesh contents</span><select aria-label="Imported mesh contents" disabled={locked} value={importKind} onChange={event => setImportKind(event.target.value as "rows" | "crowns")}><option value="rows">Complete toothrows</option><option value="crowns">Single crowns · six copies per row</option></select></label>
              {[0, 1].map(i => <label key={i}>Surface {i + 1}<input aria-label={`Surface ${i + 1} file`} type="file" accept=".ply,.stl" disabled={locked} onChange={event => setFiles(current => { const next: [File | null, File | null] = [...current]; next[i] = event.target.files?.[0] ?? null; return next; })} /></label>)}<button className="wear-secondary full" onClick={() => load(false)} disabled={locked || !files[0] || !files[1]}>Load selected pair</button><p className="wear-note">Files are processed in your browser. Both meshes must use the same coordinates. The higher center along Y is assigned to the upper row. You can swap the rows after loading.</p></div></details>
              {info && <button className="wear-text-button" disabled={locked} onClick={() => { clearTrace(); setBusy(true); setError(""); post({ type: "swap" }); }}><ArrowLeftRight size={13} /> Swap upper and lower rows</button>}
            </details>
          </section>

          <section className="wear-section" hidden={panel !== "setup" || !original}>
            <h2>Tooth row setup <Layers3 size={15} /></h2>
            <p className="wear-note">{setupStarted || hasResettableRun
              ? "Reset clears accumulated wear and restores the last prepared alignment and grid."
              : "Adjust the alignment and choose a bite model below. Then continue to Run to prepare its wear grid."}</p>
            {running ? <button className="wear-secondary full" onClick={pause}><Pause size={14} />Pause to reset</button>
              : <button className="wear-secondary full" disabled={locked || !hasResettableRun} onClick={() => prepare(true)}><RotateCcw size={14} />Reset to unworn teeth</button>}
            {crownRows && !validCrownSpacing && <div className="wear-crown-spacing">
              <div role="status" aria-live="polite" className="wear-warning">
                {!validCrownPitch ? "Enter positive tooth spacing under Row alignment and crown angles." : crownCheckError || (!currentCrownCheck ? "Checking crown clearance…" : currentCrownCheck.rows.some(row => row.status === "intersecting") ? "Neighboring crowns intersect. Increase their spacing before preparing." : "Increase tooth spacing to verify crown clearance before preparing.")}
              </div>
              {currentCrownCheck && !currentCrownCheck.clear && <>
                <p className="wear-note">{currentCrownCheck.rows.filter(row => row.intersectingPairs > 0).map(row => `${row.row === "upper" ? "Upper" : "Lower"}: ${row.intersectingPairs} intersecting pairs`).join(" · ")}</p>
                <button className="wear-primary full" disabled={poseLocked} onClick={() => changeCrownPitch(Math.ceil(currentCrownCheck.suggestedPitch * 1000) / 1000)}>Space teeth to clear · {format(Math.ceil(currentCrownCheck.suggestedPitch * 1000) / 1000, 3)} {unit}</button>
              </>}
            </div>}
            <details className="wear-options" open={activeSetupMode ? true : undefined}><summary>{crownRows ? "Row alignment and crown angles" : "Row alignment"}</summary>
            <fieldset className="wear-pose" disabled={poseLocked}>
              <legend>{selectedRow === "upper" ? "Upper" : "Lower"} {eachCrownTarget && crownRows ? "crown tilt · linked across all six" : "whole-row setup pose"}</legend>
              <p className="wear-note">Choose a row above the model, then drag its Move arrows or Rotate rings.{crownRows && " Select Each upper crown or Each lower crown to turn each of the six teeth around its own center."}</p>
              {!eachCrownTarget && <dl className="wear-pose-readout"><div><dt>Position · {unit}</dt><dd>{selectedPose.translation.map((value, axis) => <span key={axis}>{["X", "Y", "Z"][axis]} <b>{format(value, 2)}</b></span>)}</dd></div></dl>}
              {crownRows && <>
                <label className="wear-check"><input type="checkbox" aria-label="Link upper and lower crown angles" checked={linkCrownAngles} disabled={poseLocked || !crownReferences?.every(Boolean)} onChange={event => changeCrownAngleLink(event.target.checked)} /> Same upper/lower pitch, roll & yaw</label>
                {linkCrownAngles && <table className="wear-linked-angles" aria-label="Linked upper and lower angles"><thead><tr><th>Row</th><th>Pitch</th><th>Roll</th><th>Yaw</th></tr></thead><tbody>
                  {crownInclinations?.map((angles, i) => <tr key={i}><th>{i === 0 ? "Upper" : "Lower"}</th>{(["pitch", "roll", "axialYaw"] as const).map(key => <td key={key}>{angles?.[key] == null ? "—" : `${format(angles[key]!, 1)}°`}</td>)}</tr>)}
                </tbody></table>}
                <CrownAngles key={selectedRow} value={crownInclinations?.[selectedRowIndex] ?? null} axialYaw={toothAxisReference ? measureCrownAxialYaw(toothAxisReference, crownRotations[selectedRowIndex], selectedPose.rotation, selectedRow) : null} row={selectedRow === "upper" ? "Upper" : "Lower"} disabled={poseLocked} onChange={target => changeCrownAngles(selectedRow, target)} />
              </>}
              <details className="wear-angle-details" open={crownRows ? undefined : true}><summary>Source rotations · X / Y / Z</summary>
                <dl className="wear-pose-readout"><div><dt>{eachCrownTarget ? "Each crown" : "Whole row"} · °</dt><dd>{(eachCrownTarget ? crownRotations[selectedRowIndex] : selectedPose.rotation).map((value, axis) => <span key={axis}>{["X", "Y", "Z"][axis]} <b>{format(value, 2)}</b></span>)}</dd></div></dl>
                <p className="wear-note">These rotations are relative to the original mesh, applied X then Y then Z.</p>
              </details>
              {eachCrownTarget && crownRows
                ? <button className="wear-text-button" disabled={!crownRotations[selectedRowIndex].some(v => v !== 0)} onClick={() => changeCrownRotation(selectedRow, [0, 0, 0])}><RotateCcw size={12} /> Restore crown tilt</button>
                : <button className="wear-text-button" disabled={!selectedPose.translation.some(v => v !== 0) && !selectedPose.rotation.some(v => v !== 0)} onClick={() => changeRowPose(selectedRow, identityUpperSetupPose())}><RotateCcw size={12} /> Restore source pose</button>}
            </fieldset>
            {crownRows && <div className="wear-crown-spacing">
              <NumberField label="Tooth spacing" value={crownPitch} min={0.001} max={1e6} step="any" suffix={unit} disabled={poseLocked} onChange={changeCrownPitch} />
              <p className="wear-note">Spacing is measured between neighboring crown centers. Both rows keep their half-tooth stagger.</p>
            </div>}
            </details>
            <details className="wear-options"><summary>Grid resolution and starting position</summary>
            <div className="wear-field-pair"><NumberField label={reducedFood?"Base column pitch":"Column pitch"} value={spacing} min={0.001} step="any" suffix={unit} disabled={locked} onChange={v => { setSpacing(v); setDirty(true); }} /><label className="wear-field"><span>Scan length unit</span><select value={unit} disabled={locked || slidingBitesDone > 0 && mmPerUnit !== undefined} onChange={e => setUnit(e.target.value)}><option value="u">Native units</option><option value="mm">Millimetres</option><option value="cm">Centimetres</option></select></label></div>
            <p className="wear-note">{hinged ? "Pitch sets the radial and transverse sampling distances. Contact positions are continuous along each arc." : "Smaller pitch retains finer detail. Y surfaces stay continuous."} Unit labels do not rescale your files.</p>
            {!slidingWear && spreadControl}
            {translationalGrid && !slidingWear && <>
              <NumberField label="Thin-wall chipping" value={chipThickness} min={0} max={spacing * 8} step="any" suffix={unit} disabled={locked || vegetationEnabled} onChange={value => { setChipThickness(value); setDirty(true); }} />
              <p className="wear-note">0 disables chipping. Otherwise, narrow caps below this width can break back to nearby contact-wear depth. Use more than one grid pitch to resolve it. A geometric approximation, not a fracture model; vegetation must be off.</p>
              {!validChipping && <p className="wear-warning">Use a thickness from 0 to eight pitches with vegetation off.</p>}
              {(snapshot?.chipThickness ?? 0) > 0 && <p className="wear-note">Chipped volume: upper {format(snapshot?.chippedUpperVolume ?? 0)} · lower {format(snapshot?.chippedLowerVolume ?? 0)} {unit}³. Included in total removal; separate from contact wear.</p>}
            </>}
            <label className="wear-check"><input type="checkbox" checked={autoSeat} disabled={locked} onChange={e => { setAutoSeat(e.target.checked); setDirty(true); }} /> Start near first {contactSpread > 0 ? "direct contact" : "contact"}</label>
              {autoSeat && <><NumberField label={hinged ? "Rear-tooth travel to first direct contact" : "Starting gap along Y"} value={startingGap} min={0} step="any" suffix={unit} disabled={locked} onChange={value => { setStartingGap(value); setDirty(true); }} /><p className="wear-note">{hinged ? "Rotate the lower row to leave this much rear-tooth arc travel before the first direct contact. Closure is measured from that pose." : "Move the upper row along Y to leave this gap before first contact. Closure is measured from that pose."}</p>{!validStartingGap && <p className="wear-warning">Use a finite, nonnegative starting gap.</p>}</>}
            {!autoSeat && <label className="wear-check"><input type="checkbox" checked={autoOpen} disabled={locked} onChange={e => { setAutoOpen(e.target.checked); setDirty(true); }} /> {hinged ? "Rotate lower jaw open to clear initial overlap" : "Automatically clear initial overlap along Y"}</label>}
            </details>
            <details className="wear-options wear-import"><summary>Restore a saved setup</summary><div><label>Run or sweep setup JSON<input aria-label="Restore setup and settings from JSON" type="file" accept=".json,application/json" disabled={poseLocked} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void restoreSetup(file); }} /></label><p className="wear-note">Load the matching original teeth first. The JSON restores alignment and simulation settings for a new run on unworn teeth.</p></div></details>
            {!validSetup && <p className="wear-warning wear-pose-warning">Check the row poses and jaw motion settings before preparing.</p>}
            {(!validContactSpread || !validStartingGap || !validChipping || !Number.isFinite(spacing) || spacing <= 0) && <p className="wear-warning">Check grid resolution and starting position before preparing.</p>}
            {snapshot && <div className="wear-prepared"><Check size={13} /><span>{gaussianPrepared ? "Initial direct contact at" : "Initial first contact at"} <strong>{format(first, 3)} {unit}</strong> closure{hinged ? ` · lower at ${format(hingeFrame?.angleDegrees, 2)}° from setup` : snapshot.initialOpening > 0 ? ` · moved upper ${format(snapshot.initialOpening, 3)} ${unit} along +Y` : snapshot.initialOpening < 0 ? ` · seated upper ${format(-snapshot.initialOpening, 3)} ${unit} along −Y` : ""}</span></div>}
            {panel === "setup" && setupExportControls}

          </section>

          {panel === "setup" && original && <section className="wear-section wear-food-section" aria-label="Bite model setup">
            <h2>Bite model and food <Leaf size={16}/></h2>
            <label className="wear-field"><span>Bite model</span>
              <select value={reducedFood==="bundle"&&reducedFoodLaw==="effective"?"effective":reducedFood ?? "standard"} disabled={locked || setupStarted} onChange={e => {
                const value=e.target.value;
                if(value==="effective"||value==="bundle")setReducedFoodLaw(value==="effective"?"effective":"connected");
                selectFoodModel(value==="effective"?"bundle":value as "standard"|"bundle"|"dry");
              }}>
                <option value="standard">Standard tooth wear</option>
                <optgroup label="Matched hinged bites">
                  <option value="effective" disabled={unit !== "mm"}>Effective food contact + direct tooth wear</option>
                  <option value="bundle" disabled={unit !== "mm"}>Connected leaf bundle · diagnostic</option>
                  <option value="dry" disabled={unit !== "mm"}>Direct tooth wear only (no food)</option>
                </optgroup>
              </select>
            </label>
            {reducedFood && <p className="wear-note">{reducedFood === "bundle"
              ? reducedFoodLaw==="effective" ? "Each bite starts with fresh food. Local compression builds resistance, then irreversible damage releases food support. Loaded food sliding abrades each row; exposed tooth contact still produces direct wear." : "Each bite compresses a fresh leaf bundle. Food sliding on a loaded crown can abrade it. Exposed teeth also wear where they slide against each other under load."
              : "The empty jaws use the same hinge and direct wear rule as the leaf-bundle model. Direct wear requires both contact pressure and sliding, during closing or reopening. Food abrasion is zero."}</p>}
            {reducedFood === "bundle" && (reducedFoodLaw==="effective"
              ? <p className="wear-note">Release is an effective contact law, not a simulation of fragment motion. Its work parameter is provisional. Neighboring leaf tension and fragment trajectories are not resolved.</p>
              : <p className="wear-warning">Food routing is still experimental: fragments are retained after tearing, and their escape is not yet resolved. An intact pinch can stop the calculation before the torque target; an incomplete bite does not add wear.</p>)}
            {reducedFood && <>
              <label className="wear-field"><span>Contact sampling</span><select aria-label="Contact sampling" value={foodContactResolution} disabled={locked || setupStarted}
                onChange={event=>{setFoodContactResolution(normalizeFoodContactResolution(event.target.value));invalidateSetup("Contact sampling changed. Prepare the grid to start with unworn teeth at the new resolution.");}}>
                <option value="standard">Standard · one sample per cell</option>
                <option value="refined">Refined · 2 × 2 subcells</option>
              </select></label>
              <p className="wear-note">{foodContactResolution==="refined"
                ? `Each base cell becomes four independent material columns at ${format(spacing/2,3)} ${unit} pitch. Contact, food coverage and wear use those finer columns; worn surfaces are not blurred. This uses four times as many columns and can increase runtime.`
                : `Contact and wear use the base column pitch of ${format(spacing,3)} ${unit}. Refined sampling can resolve contacts missed between these samples.`}</p>
              {foodContactResolution==="refined"&&<p className="wear-note">The 300,000-column limit still applies. If preparation exceeds it, increase Base column pitch under Grid resolution and starting position. A 0.5 mm base gives 0.25 mm subcells.</p>}
            </>}
            {unit !== "mm" && <p className="wear-note">The leaf-bundle comparison requires millimetre scans. Set Scan length unit under Grid resolution and starting position if your scans use mm.</p>}
            {!running && setupStarted && <p className="wear-note">Use Reset to unworn teeth above to change bite models.</p>}
            {reducedFood === "bundle" && <>
            <ReducedFoodMaterialControls value={reducedFoodMaterial} onChange={setReducedFoodMaterial} law={reducedFoodLaw}
              disabled={locked || !!lastReduced} started={!!lastReduced} error={materialError}/>
            <details className="wear-run-details"><summary>Placement</summary>
              <label className="wear-check"><input type="checkbox" checked={reducedBundleVariation.enabled} disabled={locked || setupStarted}
                onChange={e => setReducedBundleVariation(value => ({...value, enabled: e.target.checked}))}/>Vary leaf overlap each bite</label>
              <NumberField label="Bundle seed" value={reducedBundleVariation.seed} suffix="" min={0} max={4294967295} step="1"
                disabled={locked || setupStarted || !reducedBundleVariation.enabled}
                onChange={seed => setReducedBundleVariation(value => ({...value, seed}))}/>
              <p className="wear-note">Each bite receives three fresh leaf pieces. Variation changes their positions and headings while keeping their sizes fixed. The same seed repeats the same sequence of bundles; preview shows the next bundle without advancing it.</p>
              <p className="wear-note">Maximum shift: ±{BUNDLE_JITTER.alongRowMm} mm along the row, ±{BUNDLE_JITTER.acrossRowMm} mm across it; maximum heading change: ±{BUNDLE_JITTER.angleDegrees}°. These are exploratory placement ranges.</p>
              {setupStarted && <p className="wear-note">Reset to unworn geometry to change placement settings.</p>}
            </details>
            </>}
          </section>}

          <section className="wear-section wear-jaw-section" hidden={panel !== "setup" || !original} aria-labelledby="jaw-motion-heading">
            <h2 id="jaw-motion-heading">Jaw motion <Rotate3d size={16}/></h2>
            {!reducedFood && <div className="wear-jaw-options" role="group" aria-label="Jaw motion">
                <button aria-pressed={!fixedJaw && !hinged} disabled={locked} onClick={() => changeJawMotion("closing")}><ArrowDown size={17} /><strong>Translate along Y</strong><span>Straight closure</span></button>
                <button aria-pressed={hinged} disabled={locked} onClick={() => changeJawMotion("hinge")}><Rotate3d size={17} /><strong>Lower jaw hinge</strong><span>Upper row stays fixed</span></button>
                <button aria-pressed={fixedJaw} disabled={locked || chipThickness > 0 || (snapshot?.chipThickness ?? 0) > 0} onClick={() => changeJawMotion("fixed")}><Leaf size={17} /><strong>Hold jaw fixed</strong><span>Vegetation wear only</span></button>
              </div>}
            {reducedFood && <p className="wear-note">The lower jaw rotates about the hinge; the upper row stays fixed.</p>}
              {hinged && <details className="wear-run-details" open><summary>Hinge position &amp; motion preview</summary><fieldset className="wear-pose wear-hinge-panel">
                <legend>Hinge position</legend>
                {setupStarted && <p className="wear-note">Reset to unworn teeth to edit the hinge. Motion preview preserves the current worn surfaces.</p>}
                <div className="wear-field-pair">
                  <NumberField label="Rear tooth to hinge · X" value={hingeDistance} min={0.001} step="any" suffix={unit} disabled={locked || setupStarted} onChange={value => {
                    setHingeDistance(value); invalidateSetup("Hinge position changed. Prepare the grid to apply it.");
                  }} />
                  <NumberField label="Vertical offset · Y" value={hingeOffset} step="any" suffix={unit} disabled={locked || setupStarted} onChange={value => {
                    setHingeOffset(value); invalidateSetup("Hinge height changed. Prepare the grid to apply it.");
                  }} />
                </div>
                {panel === "setup" && previewPose && !activeBundle && <HingeMotionControls pose={previewPose} fraction={motionFraction} onFraction={previewHingeMotion}
                  unit={unit} prepared={!!preparedStroke} worn={hasWornSurfaces} lastPeak={preparedStroke?.slidingBites?.peakClosure} />}
                {wantsWaferPreview && <p className="wear-note">Using the hinge controls exits the wafer preview; it does not change the food model or wear.</p>}
                <p className="wear-note">X measures straight back from {crownRows || !info ? "the rear lower crown center" : "the estimated rear end of the lower mesh at occlusal height"}. Its default is 10 cm for millimetre-scale teeth. Positive Y raises the joint at that X position.</p>
                {!validHinge && <p className="wear-warning">Enter a positive hinge distance and a finite vertical offset.</p>}
                <label className="wear-check"><input type="checkbox" checked={showHinge} onChange={event => { setShowHinge(event.target.checked); if (event.target.checked) setFitKey(k => k + 1); }} /> Show hinge guides</label>
                {showHinge && <p className="wear-note">Blue guides show X and Y in the setup pose. The gold radius follows the rear tooth.</p>}
                {!viewingMotion && hingeFrame && snapshot && <p className="wear-note">Lower jaw rotation from setup <strong>{format(hingeFrame.angleDegrees, 2)}°</strong></p>}
              </fieldset></details>}
            {!fixedJaw && <details className="wear-run-details" open><summary>Closure limit and reference</summary>
              {!fixedJaw && <NumberField label={stopMode === "contact" ? "Closure past first contact" : "Maximum closure"} value={depth} min={0.001} step="any" suffix={unit} disabled={locked || !!lastReduced} onChange={setDepth} />}
            <label className="wear-field"><span>{repeatedSliding ? "Per-bite closure limit" : "Preset stopping point"}</span><select value={stopMode} disabled={locked || !!lastReduced} onChange={e => setStopMode(e.target.value as "contact" | "total")}><option value="contact">Distance beyond initial {gaussianPrepared ? "direct" : "first"} contact</option><option value="total">Total closure from prepared pose</option></select></label>
              <p className="wear-note">This sets the motion-preview range and the maximum closing travel. A configured force, torque or contact limit can reverse the bite sooner.</p>
              {(!Number.isFinite(depth) || depth <= 0) && <p className="wear-warning">Enter a closure distance greater than zero.</p>}
            </details>}
            {fixedJaw ? <details className="wear-run-details"><summary>Vegetation pull increment</summary>
              <NumberField label="Pull increment" value={pullDistance} min={0.001} step="any" suffix={unit} disabled={locked} onChange={setPullDistance} />
              <p className="wear-note">Both toothrows stay at their current pose{snapshot ? ` (${format(closure, 3)} ${unit} closure)` : " after grid preparation"}. Only vegetation advances. The stopping distance includes any vegetation already pulled in this run; increase it to continue.</p>
              <p className="wear-note">Set the band and bundle size in Sideways vegetation settings so vegetation slides against the teeth. Existing tooth-to-tooth wear is preserved; fixed-jaw pulls add vegetation wear only.</p>
              {!validRun && <p className="wear-warning">Use positive, finite pull distances and valid vegetation settings in Setup.</p>}
            </details> : <details className="wear-run-details"><summary>Increments and wear allocation</summary>
            {!repeatedSliding && <NumberField label={hinged ? "Increment · rear arc" : "Closure increment"} value={step} min={0.001} step="any" suffix={unit} disabled={locked} onChange={setStep} />}
            {!reducedFood && <div className="wear-share"><div><span>Wear allocation</span><strong>{share}% upper / {100 - share}% lower</strong></div><input aria-label="Upper wear percentage" type="range" min={0} max={100} step={5} value={share} disabled={locked || closure > 0} onChange={e => setShare(Number(e.target.value))} /><div className="wear-range-labels"><span>Lower only</span><span>Equal</span><span>Upper only</span></div></div>}
            <p className="wear-note">{reducedFood ? "Direct wear is split equally between the two rows. In the leaf-bundle mode, food abrasion follows loaded sliding on each face." : slidingWear ? `${hinged ? "Closure measures travel at the rear lower tooth." : "Closure measures upper-row travel along −Y."} The wear allocation sets each row’s share of permanent abrasion.` : hinged ? "Each lower tooth travels an arc about the same joint. The stop distance and increment measure travel at the rear tooth. Farther teeth travel farther per degree. The wear share divides overlapping material along each contact arc." : "The upper translates along −Y. At direct contact, the wear share divides the overlap along Y between the two teeth. A 50/50 split removes equal depths while both have material."}</p>
            {gaussianPrepared && <p className="wear-note">{hinged ? "The stopping reference and contact area use direct contact along the same arc. Wear from neighboring arcs can begin earlier." : "The stopping reference and projected contact area measure direct same-cell contact. Gaussian neighboring-cell wear can begin earlier."}</p>}
            </details>}
          </section>

          <section className="wear-section" hidden={panel !== "setup" || !original || fixedJaw} aria-label="Tooth contact setup">
            <h2>Tooth contact and wear <Layers3 size={15}/></h2>
            {!fixedJaw && <details className="wear-run-details"><summary>{reducedFood ? "Bite torque and contact stiffness" : "Tooth contact and sliding wear"}</summary>
                {!reducedFood && <label className="wear-check"><input type="checkbox" checked={slidingWear} disabled={locked} onChange={event => {
                  selectSlidingWear(event.target.checked, jawMotion);
                  setDirty(true); setStatus("Prepare the wear grid to apply the selected tooth wear rule.");
                }} /> Use tooth-to-tooth sliding wear</label>}
                {slidingWear ? <>
                  {!reducedFood && <label className="wear-field"><span>Sliding wear stroke</span><select disabled={locked || setupStarted && !!snapshot?.slidingWear} value={repeatSliding ? "bites" : "closing"} onChange={event => setRepeatSliding(event.target.value === "bites")}>
                    <option value="bites">Repeated opening and closing</option><option value="closing">Single closing stroke</option>
                  </select></label>}
                  {repeatedSliding && <>
                    {!reducedFood && <label className="wear-field"><span>Reopen each bite at</span><select value={biteStop} disabled={locked} onChange={e => setBiteStop(e.target.value as typeof biteStop)}>
                      <option value="indentation">Local indentation limit</option><option value="force">Total contact force</option>
                      {hinged && <option value="torque">One-sided hinge torque</option>}
                    </select></label>}
                    {biteStop === "force" && <>
                      <NumberField label="Target bite force" value={forceStop.targetForce} min={0} step="any" suffix="N" disabled={locked} onChange={value => setForceStop(s => ({ ...s, targetForce: value }))} />
                      <NumberField label="Normal contact stiffness" value={forceStop.contactStiffness} min={0} step="any" suffix={`N/${unit}³`} disabled={locked} onChange={value => setForceStop(s => ({ ...s, contactStiffness: value }))} />
                      <p className="wear-note">Each contact contributes its surface area × normal indentation × stiffness. The jaw reopens when their sum reaches the target, closure reaches the configured limit, or a contacting layer reaches its full thickness. Force and stiffness are experimental settings.</p>
                    </>}
                    {torqueSelected && <>
                      <NumberField label="Hinge torque on the modeled side" value={torqueNm} min={0} step="any" suffix="N·m" disabled={locked || !!lastReduced} onChange={setTorqueNm} />
                      <NumberField label="Effective contact stiffness" value={pairStiffness} min={0} step="any" suffix="N/mm³" disabled={locked || !!lastReduced} onChange={setPairStiffness} />
                      <p className="wear-note">{reducedFood ? "Each contact contributes its force times its lever arm about the hinge. Both rows retain their accumulated wear after the jaw reopens." : "Each contact contributes its force times its perpendicular lever arm about the joint. The bite reverses when tooth and food contacts together reach the target, or earlier at the closure or layer limit."}</p>
                      <details className="wear-run-details"><summary>Where the torque and stiffness come from</summary>
                        <p className="wear-note">The adult Camarasaurus reconstruction gives 389–1,036 N at the front teeth for both sides together. Equal loading on each side and a 0.45 m anterior lever estimated from Fig. 5C give 87–233 N·m per side. The starting value of 160 N·m is the rounded midpoint. <a href={TORQUE_SOURCE} target="_blank" rel="noreferrer">Button et al., Table 5 and Fig. 5C</a></p>
                        <p className="wear-note">Compression tests on pig molars in their supporting jaw gave an apparent modulus of 944 MPa. Assuming 10 mm of compliant support on each side of a contacting pair gives 944 / (10 + 10) = 47.2 N/mm³. Applying that whole-tooth response to individual patches is an approximation. Camarasaurus contact stiffness remains unknown. <a href={STIFFNESS_SOURCE} target="_blank" rel="noreferrer">Popowics et al., Table 1</a></p>
                        <button className="wear-text-button" disabled={locked || !!lastReduced} onClick={() => { setTorqueNm(DEFAULT_HINGE_TORQUE_NM); setPairStiffness(DEFAULT_PAIR_STIFFNESS); }}>Restore reference values</button>
                      </details>
                      {!mmPerUnit && <label className="wear-field"><span>Scan length unit</span><select value={unit} disabled={locked} onChange={e => setUnit(e.target.value)}><option value="u">Choose unit</option><option value="mm">Millimetres</option><option value="cm">Centimetres</option></select></label>}
                      {!reducedFood && <label className="wear-field"><span>Food wafer</span><select value={waferMode} disabled={locked} onChange={e => setWaferMode(e.target.value as WaferMode)}>
                        <option value="off">No wafer</option><option value="soft" disabled={unit !== "mm"}>Soft nonabrasive wafer</option>
                        <option value="mild" disabled={unit !== "mm"}>Abrasive wafer</option>
                      </select></label>}
                      {unit !== "mm" && !foodWafer && !reducedFood && <p className="wear-note">Food wafer presets use millimeter scans.</p>}
                      {foodWafer && <>
                        <label className="wear-field"><span>Food motion</span><select value={waferSettings.motion ?? "shared"} disabled={locked}
                          onChange={e => setWaferSettings(s => ({ ...s, motion: e.target.value as FoodWaferSettings["motion"] }))}>
                          <option value="lower-carried">Carried by lower teeth</option><option value="shared">Shared between rows</option>
                        </select></label>
                        <p className="wear-note">{waferSettings.motion === "lower-carried" ? "The lower teeth lift a fresh sheet into the upper crowns. As a patch catches, it can slide along the teeth and tear." : "Nearby upper and lower surfaces share the load and sliding of a fresh sheet."} {waferMode === "soft" ? "This sheet cushions the bite with zero food abrasion." : "Food abrasion requires pressure and sliding."} Direct tooth contact can still wear both rows.</p>
                        <label className="wear-check"><input type="checkbox" checked={showWafer} onChange={e => { setShowWafer(e.target.checked); setMotionFraction(null); }} /> Show wafer and preview a bite</label>
                        {showWafer && !preparedStroke?.slidingWear && <p className="wear-note">Prepare the wear grid to see the wafer on these teeth.</p>}
                        {wantsWaferPreview && (activeWafer
                          ? <WaferMotionControls key={waferJump} progress={waferProgress} onProgress={setWaferProgress} peakClosure={activeWafer.peakClosure} />
                          : <p className={waferPreviewError ? "wear-warning" : "wear-note"}>{waferPreviewError || "Calculating the next bite on the current tooth surfaces…"}</p>)}
                        <details className="wear-run-details"><summary>Experimental wafer properties</summary>
                          <div className="wear-field-pair">
                            <NumberField label="Sheet thickness" value={waferSettings.thickness} min={0} step="any" suffix="mm" disabled={locked} onChange={v => setWaferSettings(s => ({ ...s, thickness: v }))} />
                            <NumberField label={waferSettings.motion === "lower-carried" ? "Lower support span" : "Bridge span"} value={waferSettings.bridgeSpan} min={0} step="any" suffix="mm" disabled={locked} onChange={v => setWaferSettings(s => ({ ...s, bridgeSpan: v }))} />
                          </div>
                          <NumberField label="Nominal peak food pressure" value={waferSettings.yieldPressure} min={0} step="any" suffix="MPa" disabled={locked} onChange={v => setWaferSettings(s => ({ ...s, yieldPressure: v }))} />
                          {waferMode === "mild" && <NumberField label="Food abrasion coefficient" value={waferSettings.abrasionCoefficient} min={0} step="any" suffix="MPa⁻¹" disabled={locked} onChange={v => setWaferSettings(s => ({ ...s, abrasionCoefficient: v }))} />}
                          {waferMode === "mild" && <p className="wear-note">The comparison setting is {DEFAULT_FOOD_WAFER.abrasionCoefficient} MPa⁻¹. Your setting is {format(waferSettings.abrasionCoefficient / DEFAULT_FOOD_WAFER.abrasionCoefficient, 2)}× that value. The abrasion rate for Camarasaurus food is unknown.</p>}
                          <p className="wear-note">{waferSettings.motion === "lower-carried"
                            ? "Lower support span sets how far across the lower teeth a patch can rest. At peak local pressure the model switches which side grips the food. This is an assumed grip rule. Fully torn food stops carrying load."
                            : "The bridge span sets the diameter over which a patch can find support. Each patch fits the initial gap, reaches peak pressure halfway through compression, then loses load as it tears."} A thinner starting gap reduces the peak pressure.</p>
                          <button className="wear-text-button" disabled={locked} onClick={() => setWaferSettings(s => ({ ...DEFAULT_FOOD_WAFER, motion: s.motion }))}>Restore wafer properties</button>
                        </details>
                        <details className="wear-run-details"><summary>What the studies tell us</summary>
                          <p className="wear-note">Researchers applied 0.4 MPa to fresh leaves to measure water status. Separate puncture tests show that a leaf rapidly loses load when pierced. The model uses 0.4 MPa as a starting pressure and assumes that pressure peaks halfway through compression. <a href={FOOD_WAFER_SOURCES.leafCompression} target="_blank" rel="noreferrer">Leaf compression</a> · <a href={FOOD_WAFER_SOURCES.leafPuncture} target="_blank" rel="noreferrer">Leaf puncture</a></p>
                          <p className="wear-note">In a chewing machine, horse teeth lost less height with wet lucerne than with water alone, and more with grass or added grit. Abrasive particles can also wear enamel during sliding. The soft wafer isolates cushioning. The abrasive wafer adds wear from estimated food slip along the tooth. <a href={FOOD_WAFER_SOURCES.foodMastication} target="_blank" rel="noreferrer">Chewing experiment</a> · <a href={FOOD_WAFER_SOURCES.enamelAbrasion} target="_blank" rel="noreferrer">Enamel sliding tests</a></p>
                          <p className="wear-note">On the studied Camarasaurus toothrows, the typical sequence starts at the tip, extends to one cutting edge, then joins both. Compare the location and order of facets on each row. The fossil stages have no known bite count. <a href={FOOD_WAFER_SOURCES.fossilFacets} target="_blank" rel="noreferrer">Wiersma &amp; Sander, Fig. 7</a></p>
                        </details>
                      </>}
                    </>}
                    {slidingForce && !reducedFood && <>
                      <label className="wear-check"><input type="checkbox" checked={headOnEnabled} disabled={locked} onChange={e => setHeadOnEnabled(e.target.checked)} /> Add pressure wear at repeated head-on contacts</label>
                      {headOnEnabled && <>
                        <NumberField label="Reference contact pressure" value={torqueSelected ? torqueReferenceMPa : referencePressure} min={0} step="any" suffix={torqueSelected ? "MPa" : `N/${unit}²`} disabled={locked} onChange={torqueSelected ? setTorqueReferenceMPa : setReferencePressure} />
                        <NumberField label="Wear per reference cycle" value={headOnPercent} min={0} max={100} step="any" suffix="%" disabled={locked} onChange={setHeadOnPercent} />
                        <p className="wear-note">Each bite loads and unloads a patch. Higher local pressure builds fatigue faster. Missed bites preserve prior exposure. Once enough exposure accumulates, a head-on bite at the reference pressure removes this percentage of the reference indentation, split by the wear share.</p>
                        <details className="wear-run-details"><summary>Contact-fatigue assumptions</summary>
                          <p className="wear-note">Cycle exposure scales with squared peak pressure. The head-on contribution fades to zero when sliding reaches 25% of loaded travel. One reference cycle builds exposure before subsequent cycles can remove material. These settings approximate surface loss without resolving enamel cracks.</p>
                          <p className="wear-note">Normal cyclic indentation can cause enamel cracking. The pressure scale and conversion to surface loss are uncalibrated for these crowns. <a href="https://doi.org/10.1016/j.jmbbm.2016.02.030" target="_blank" rel="noreferrer">Gao et al., 2016</a></p>
                        </details>
                      </>}
                    </>}
                  </>}
                  {!slidingForce && !torqueSelected && <p className="wear-note">Closure stops at the requested distance, {SLIDING_DEFLECTION_LIMIT} {unit} of local normal indentation, or the available thickness of a contacting layer.</p>}
                  {!reducedFood && <p className="wear-note">{repeatedSliding ? "Sliding can wear both rows during closure and while contact pressure persists on reopening. The next bite starts on the worn surfaces." : "Abrasion depends on how far the teeth slide along their loaded contact faces."}</p>}
                  {!reducedFood && setupStarted && snapshot?.slidingWear && <p className="wear-note">Reset to unworn geometry to switch stroke types.</p>}
                </>
                  : (contactSpread > 0 || !hinged && (chipThickness > 0 || vegetationEnabled)) && <p className="wear-note">Enabling sliding wear switches to direct contact and turns off Gaussian spread, chipping and vegetation for this run.</p>}
                {slidingWear && !repeatedSliding && snapshot?.slidingWear && !dirty && <p className="wear-note">Maximum contact indentation at this pose <strong>{format(snapshot.slidingMaxDeflection, 4)} {unit}</strong></p>}
              </details>}
            {forceError && <p className="wear-warning">{forceError}</p>}
          </section>

          <section className="wear-section wear-vegetation-section" hidden={panel !== "setup" || !original || !translationalGrid || slidingWear}>
            <details className="wear-run-details" key={fixedJaw ? "fixed" : "closing"}>
              <summary>{fixedJaw ? "Sideways vegetation settings" : vegetationEnabled ? "Sideways vegetation · enabled" : "Add sideways vegetation"}</summary>
            {!fixedJaw && <label className="wear-check"><input type="checkbox" checked={vegetationEnabled} disabled={vegetationLocked} onChange={e => setVegetationEnabled(e.target.checked)} /> Enable sideways branch stripping</label>}
            <p className="wear-note">Pulled branches abrade surfaces where they slide along a tooth, including areas beyond direct tooth contact.</p>
            {translationalGrid && vegetationEnabled && <>
              <label className="wear-field"><span>Vegetation path</span><select value={vegetationPathMode} disabled={vegetationLocked} onChange={e => setVegetationPathMode(e.target.value as "straight" | "flexible")}><option value="flexible">Flexible around teeth</option><option value="straight">Straight sliding paths</option></select></label>
              <label className="wear-field"><span>Pull direction</span><select value={vegetationDirection} disabled={vegetationLocked} onChange={e => setVegetationDirection(e.target.value as VegetationDirection)}><option value="+x">+X · left to right in front view</option><option value="-x">−X · right to left in front view</option><option value="+z">+Z · toward the front view</option><option value="-z">−Z · away from the front view</option></select></label>
              <div className="wear-field-pair"><NumberField label="Incoming band centre Y" value={vegetationCenterY} step="any" suffix={unit} disabled={vegetationLocked} onChange={setVegetationCenterY} /><NumberField label="Incoming thickness" value={vegetationThickness} min={0.001} step="any" suffix={unit} disabled={vegetationLocked} onChange={setVegetationThickness} /></div>
              <NumberField label="Stream thickness · bundle diameter" value={vegetationStreamThickness} min={0} step="any" suffix={unit} disabled={vegetationLocked} onChange={setVegetationStreamThickness} />
              <p className="wear-note">The band distributes bundle centres; each bundle extends half its diameter beyond its path. A bundle can slide against several teeth, including both rows at once. Wider bundles need wider gaps; diameter stays fixed while bending. Use 0 for the original thin paths.</p>
              {vegetationPathMode === "flexible" && <><NumberField label="Bend reach" value={vegetationBendReach} min={0} step="any" suffix={unit} disabled={vegetationLocked} onChange={setVegetationBendReach} /><p className="wear-note">Total vertical and sideways detour allowed, including return to the band at the exit. Paths need an open way through. Bends use column-pitch steps; less than one pitch gives straight paths.</p></>}
              <div className="wear-field-pair"><NumberField label="Abrasion per pull distance" value={abrasionRate} min={0.000001} step="any" suffix="u/u" disabled={vegetationLocked} onChange={setAbrasionRate} />{!fixedJaw && <NumberField label="Pull per closure distance" value={pullPerClosure} min={0} step="any" suffix="u/u" disabled={vegetationLocked} onChange={setPullPerClosure} />}</div>
              <p className="wear-note">The entrance and exit band stay at this world Y. {fixedJaw ? "The jaw stays fixed while vegetation is pulled to the total distance set in Run." : "Closure combines tooth contact wear with vegetation pulls at the ratio above; use 0 for manual pulls only."}</p>
              {!validVegetation && <p className="wear-warning">Enter a finite band centre, positive band thickness and abrasion rate, and nonnegative bundle diameter, bend reach, and pull-to-closure ratio.</p>}
              <p className="wear-note wear-vegetation-model">Recession is continuous; route detail still follows the column pitch. Paths that cannot reach the exit add no abrasion. No branch forces or tension are solved. Surface colors show the latest wear type; measurements separate both sources. Settings lock after the first vegetation pull; reset to change them.</p>
            </>}
            </details>
          </section>

          <section className="wear-section" hidden={panel !== "setup" || !original}>
              {!hinged && (chipThickness > 0 || (snapshot?.chipThickness ?? 0) > 0) && <div className="wear-fixed-preparation">
                <p>This setup uses thin-wall chipping, which cannot run with vegetation. Rebuilding turns chipping off and resets wear to the unworn setup.</p>
                <button className="wear-secondary full" disabled={!original || locked || !validSetup || !validCrownSpacing || !validContactSpread || !validStartingGap || !Number.isFinite(spacing) || spacing <= 0} onClick={() => prepare(false, true)}>Rebuild for fixed-jaw vegetation</button>
              </div>}
            {validCrownSpacing && <button className="wear-primary full" disabled={locked} onClick={() => showPanel("run")}>Continue to Run <ChevronRight size={15} /></button>}
          </section>

          {panel === "run" && !original && <section className="wear-section"><h2>Run a simulation</h2>
            <p className="wear-note">{busy ? status : "Load a pair of tooth rows before choosing how to wear them."}</p>
            {!busy && <button className="wear-primary full" onClick={() => showPanel("setup")}>Choose tooth rows <ChevronRight size={14} /></button>}
          </section>}
          <section className="wear-section wear-jaw-section" hidden={panel !== "run" || !original} aria-labelledby="run-heading">
            <h2 id="run-heading">Run simulation <Play size={16} /></h2>
            <p className="wear-note">Bite model: <strong>{reducedFood === "bundle" ? reducedFoodLaw==="effective"?"Effective food contact + direct tooth wear":"Connected leaf bundle · diagnostic" : reducedFood === "dry" ? "Direct tooth wear only (no food)" : "Standard tooth wear"}</strong></p>
            <button type="button" className="wear-text-button" onClick={() => showPanel("setup")}>Edit motion and wear settings in Setup <ChevronRight size={13}/></button>
            <p className="wear-note">{fixedJaw ? "Jaw held fixed" : `${hinged ? "Lower-jaw hinge" : "Translation along Y"} · ${format(depth, 3)} ${unit} ${stopMode === "contact" ? "past initial contact" : "maximum closure"}`}</p>
            <div>
              {repeatedSliding && <NumberField label="Number of bites" value={slidingBiteCount} min={1} step="1" suffix="bites" disabled={locked} onChange={setSlidingBiteCount} />}
              {fixedJaw && <NumberField label="Total pull distance" value={pullTarget} min={0.001} step="any" suffix={unit} disabled={locked} onChange={setPullTarget} />}
            </div>
            {reducedFood && <p className="wear-note">The lower jaw reopens at {format(torqueNm, 2)} N·m or the closure limit. Each bite starts on the worn teeth.</p>}
            {repeatedSliding && (!Number.isSafeInteger(slidingBiteCount) || slidingBiteCount < 1) && <p className="wear-warning">Enter a positive whole number of bites.</p>}
            {!fixedJaw && (!Number.isFinite(depth) || depth <= 0) && <p className="wear-warning">Enter a closure distance greater than zero.</p>}
            {fixedJaw && (!Number.isFinite(pullTarget) || pullTarget <= 0) && <p className="wear-warning">Enter a pull distance greater than zero.</p>}
            {repeatedSliding && forceError && <p className="wear-warning">{forceError}</p>}
            {hinged && !validHinge && <p className="wear-warning">Check the hinge distance and vertical offset in Setup → Jaw motion.</p>}
            {dirty && snapshot && <p className="wear-warning">Prepare the grid to apply edited settings, or reset to restore the last prepared settings.</p>}
            {snapshot && (repeatedSliding ? slidingBiteCount < slidingBitesDone : fixedJaw ? pullTarget < cumulativePull - 1e-8 : target < closure - 1e-8) && <p className="wear-warning">Reset the run to use a stopping point before the current {repeatedSliding ? "bite count" : fixedJaw ? "cumulative pull distance" : "closure"}.</p>}
            {original && canPrepare && (!snapshot || dirty)
              ? <button className="wear-primary full" onClick={() => prepare()}><Layers3 size={14} />Prepare wear grid</button>
              : (!original || !snapshot || dirty) && !busy && <button className="wear-secondary full wear-setup-link" onClick={() => showPanel("setup")}><Layers3 size={14} />{!original ? "Load teeth in Setup" : "Review settings in Setup"}<ChevronRight size={13} /></button>}
            {((snapshot && !dirty && !complete) || running) && <div className="wear-run-buttons"><button className="wear-primary" disabled={running ? false : !canAdvance} onClick={() => running ? pause() : advance(true)}>{running ? <Pause size={16} /> : <Play size={16} />}{running ? "Pause" : repeatedSliding ? "Run bites" : fixedJaw ? "Run vegetation" : "Run wear"}</button><button className="wear-secondary" disabled={!canAdvance} onClick={() => advance(false)} title={repeatedSliding ? "Run one complete bite cycle" : fixedJaw ? "Pull one vegetation increment without moving the jaw" : "Advance one closure increment"}><SkipForward size={16} />{repeatedSliding ? "One bite" : "Step"}</button></div>}
            {setupStarted && !running && <button className={complete ? "wear-primary full" : "wear-secondary full"} onClick={() => {
              if (lastReduced) setContactMetric(lastReduced.reducedFood === "bundle" ? "foodWear" : "directWear");
              setContactPick(null); showPanel("display");
            }}>{lastReduced ? "Inspect wear by source" : "Inspect worn surfaces"} <ChevronRight size={14}/></button>}
            {hasResettableRun && <button className="wear-text-button" disabled={locked} onClick={() => prepare(true)}><RotateCcw size={13} />Reset to unworn teeth</button>}
            {!fixedJaw && !repeatedSliding && snapshot && closure < first && <button className="wear-text-button" disabled={!canAdvance} onClick={contactJump}>Move to initial {gaussianPrepared ? "direct-contact" : "first-contact"} closure <ChevronRight size={12} /></button>}
            {translationalGrid && vegetationEnabled && !slidingWear && !fixedJaw && <details className="wear-run-details"><summary>Manual vegetation pull</summary>
              {!fixedJaw && <div className="wear-manual-pull"><NumberField label="Manual pull distance" value={pullDistance} min={0.001} step="any" suffix={unit} disabled={locked} onChange={setPullDistance} /><button className="wear-secondary full" disabled={!canPull} onClick={pullVegetation}><Leaf size={14} /> Pull vegetation at current pose</button></div>}
              <p className="wear-note">Pull vegetation at the current jaw position without advancing closure. Set the band and material in Setup; view paths and wear in Inspect.</p>
            </details>}
                {lastReduced?.foodRoutingLimited && <p className="wear-warning" role="status"><strong>Food/contact model limit.</strong> The incomplete bite was discarded without adding wear or increasing the bite count. Earlier completed wear remains available in Inspect and export. The failed trial does not establish a physical jam or tear. Reset before running more bites.</p>}
                {lastReduced?.foodPackingContact&&<p className="wear-note" role="status">Dense retained food stopped this bite; {format(lastReduced.foodPackingContact.peakProjectedPressureMPa,3)} MPa peak projected pressure. Fragment escape remains unresolved; this rigid residual-thickness limit is not a calibrated plant strength.</p>}
                {lastReduced && <details className="wear-run-details"><summary>Bite loads and wear totals</summary>
                  <dl className="wear-cycle-metrics">
                    {lastReduced.foodRoutingLimited && <div><dt>Run stopped at</dt><dd>Food/contact model limit · incomplete bite</dd></div>}
                    {lastReduced.foodPackingContact&&<div><dt>Run stopped at</dt><dd>Dense retained food · completed bite</dd></div>}
                    <div><dt>{lastReduced.foodRoutingLimited?"Last trial pose":"Last bite reversal"}</dt><dd>{format(lastReduced.peakClosure,3)} mm · {format((lastReduced.reversalTorque ?? 0)/1000,2)} N·m</dd></div>
                    <div><dt>Food load · upper / lower</dt><dd>{format(lastReduced.upperFoodN,2)} / {format(lastReduced.lowerFoodN,2)} N</dd></div>
                    <div><dt>Direct contact at reversal</dt><dd>{format(lastReduced.reversalForce ?? 0,2)} N</dd></div>
                    {lastReduced.effectiveFood ? <>
                      <div><dt>Effective support released · equivalent volume</dt><dd>{format(lastReduced.effectiveFood.releasedEquivalentReferenceVolumeMm3,3)} mm³</dd></div>
                      <div><dt>Food release / friction work</dt><dd>{format(lastReduced.effectiveFood.contactReleaseWorkNmm,4)} / {format(lastReduced.effectiveFood.frictionWorkNmm,4)} N·mm</dd></div>
                    </> : lastReduced.reducedFood === "bundle" && lastReduced.foodTransport && <>
                      <div><dt>Sampled material · initial / retained</dt><dd>{format(lastReduced.foodTransport.initialReferenceVolumeMm3,3)} / {format(lastReduced.foodTransport.retainedReferenceVolumeMm3,3)} mm³</dd></div>
                      <div><dt>Coverage ledger balance error</dt><dd>{format(lastReduced.foodTransport.massResidualMm3,6)} mm³</dd></div>
                    </>}
                    {(["food","direct"] as const).map(source => <div key={source}>
                      <dt>{source === "food" ? "Food abrasion" : "Direct wear"} · upper / lower, all bites</dt>
                      <dd>{format(lastReduced.mechanismVolumes[source].upper,6)} / {format(lastReduced.mechanismVolumes[source].lower,6)} mm³</dd>
                    </div>)}
                  </dl>
                  {lastReduced.effectiveFood ? <p className="wear-note">Release and work values describe the last bite’s effective contact support. Equivalent released volume is bookkeeping for this contact law, not a measured volume of transported fragments. Wear totals accumulate across all completed bites.</p>
                    : lastReduced.reducedFood === "bundle" && lastReduced.foodTransport && <p className="wear-note">Amounts cover uncompressed material sampled inside the grid. Fragment motion and finite leaf supply during pull-through remain unresolved and are excluded from this balance check.</p>}
                </details>}
                {repeatedSliding && lastSlidingBite && !lastSlidingBite.reducedFood && !dirty && <details className="wear-run-details"><summary>Bite loads and wear totals</summary><dl className="wear-cycle-metrics">
                  <div><dt>Last bite peak closure</dt><dd>{format(lastSlidingBite.peakClosure, 3)} {unit}</dd></div>
                  <div><dt>Jaw reopened at</dt><dd>{lastSlidingBite.limitReason === "torque" ? "One-sided hinge torque" : lastSlidingBite.limitReason === "force" ? "Bite-force target" : lastSlidingBite.limitReason === "deflection" ? "Indentation limit" : lastSlidingBite.limitReason === "layer" ? "Layer thickness limit" : (snapshot?.materialExhausted && lastSlidingBite.peakClosure < lastSlidingBite.requestedClosure) ? "Material exhaustion" : "Closure limit"}</dd></div>
                  {lastSlidingBite.reversalForce !== undefined && <div><dt>Tooth contact force at reversal</dt><dd>{format(lastSlidingBite.reversalForce)} N</dd></div>}
                  {lastSlidingBite.reversalTorque !== undefined && <div><dt>Hinge torque at reversal</dt><dd>{mmPerUnit ? `${format(lastSlidingBite.reversalTorque * mmPerUnit / 1000, 2)} N·m` : `${format(lastSlidingBite.reversalTorque)} N·${unit}`}</dd></div>}
                  {lastSlidingBite.waferReversalTorque !== undefined && lastSlidingBite.reversalTorque !== undefined && <div><dt>Tooth / wafer torque at reversal</dt><dd>{format((lastSlidingBite.reversalTorque - lastSlidingBite.waferReversalTorque) / 1000, 2)} / {format(lastSlidingBite.waferReversalTorque / 1000, 2)} N·m</dd></div>}
                  <div><dt>Peak normal indentation</dt><dd>{format(lastSlidingBite.peakDeflection, 4)} {unit}</dd></div>
                  <div><dt>Wear during closing · both rows</dt><dd>{format(lastSlidingBite.closingUpperVolume + lastSlidingBite.closingLowerVolume, 5)} {unit}³</dd></div>
                  <div><dt>Wear during reopening · both rows</dt><dd>{format(lastSlidingBite.openingUpperVolume + lastSlidingBite.openingLowerVolume, 5)} {unit}³</dd></div>
                  {lastSlidingBite.headOnUpperVolume !== undefined && <div><dt>Head-on pressure wear · last bite</dt><dd>{format(lastSlidingBite.headOnUpperVolume + (lastSlidingBite.headOnLowerVolume ?? 0), 5)} {unit}³</dd></div>}
                  {lastSlidingBite.cumulativeHeadOnUpperVolume !== undefined && <div><dt>Head-on pressure wear · all bites</dt><dd>{format(lastSlidingBite.cumulativeHeadOnUpperVolume + (lastSlidingBite.cumulativeHeadOnLowerVolume ?? 0), 5)} {unit}³</dd></div>}
                  {lastSlidingBite.waferUpperVolume !== undefined && <div><dt>Food abrasion · last bite</dt><dd>{format(lastSlidingBite.waferUpperVolume + (lastSlidingBite.waferLowerVolume ?? 0), 5)} mm³</dd></div>}
                  {lastSlidingBite.cumulativeWaferUpperVolume !== undefined && <div><dt>Food abrasion · upper / lower, all bites</dt><dd>{format(lastSlidingBite.cumulativeWaferUpperVolume, 5)} / {format(lastSlidingBite.cumulativeWaferLowerVolume ?? 0, 5)} mm³</dd></div>}
                </dl></details>}
          </section>

          {panel !== "setup" && reducedFood === "bundle" && original && <section className="wear-section wear-food-section" aria-label="Food bundle visualization">
            <h2>Food bundle preview <Leaf size={16}/></h2>
            <button type="button" className="wear-text-button" onClick={() => showPanel("setup")}>Edit material and placement in Setup <ChevronRight size={13}/></button>
            {!preparedStroke && <p className="wear-note">Prepare the wear grid in Run to preview food contact.</p>}
            {preparedStroke && <button type="button" className="wear-secondary full" disabled={locked || !!forceError || !validRun} onClick={previewBundle}>
              {bundlePreviewLoading ? <LoaderCircle size={14} className="spin"/> : <Eye size={14}/>}
              {bundlePreviewLoading ? "Calculating food preview…" : bundlePreview ? "Recalculate food preview" : "Preview food bundle"}
            </button>}
            {bundlePreviewError && <p className="wear-warning" role="alert">{bundlePreviewError}</p>}
            {activeBundle && <>
              <ReducedFoodControls preview={activeBundle} frameIndex={bundleFrame} onFrame={setBundleFrame}
                showBundle={showFoodBundle} onShowBundle={setShowFoodBundle} showStrips={showFoodStrips} onShowStrips={setShowFoodStrips}
                xray={foodXray} onXray={setFoodXray}/>
              <button type="button" className="wear-text-button" onClick={() => setBundlePreview(null)}>Close food preview</button>
            </>}
          </section>}

          <section className="wear-section wear-vegetation-section" hidden={panel !== "display" || !original || !translationalGrid || slidingWear || !vegetationEnabled}>
            <details className="wear-run-details"><summary>Vegetation paths and wear</summary>
              <label className="wear-check"><input type="checkbox" checked={showVegetation} onChange={e => setShowVegetation(e.target.checked)} /> Show incoming band & {vegetationPathMode === "flexible" ? "bend reach" : "pull direction"}</label>
              {showVegetation && vegetationPathMode === "flexible" && <p className="wear-note">Solid outline: incoming band. Dashed outline: possible bend range. Arrows show pull direction, not individual paths.</p>}
              <div className="wear-path-display">
                <label className="wear-check"><input type="checkbox" checked={showVegetationPaths} onChange={e => setShowVegetationPaths(e.target.checked)} /><i className="vegetation-path" /> Show vegetation paths</label>
                <label className="wear-check"><input type="checkbox" checked={showSlidingContacts} onChange={e => setShowSlidingContacts(e.target.checked)} /><i className="sliding-contact" /> Show sliding contacts</label>
                <label className="wear-check"><input type="checkbox" checked={vegetationXray} disabled={!showVegetationPaths && !showSlidingContacts} onChange={e => setVegetationXray(e.target.checked)} /> See paths & contacts through teeth</label>
                {wantsTrace && <div className="wear-path-readout" role="status" aria-live="polite">
                  {traceLoading ? <span><LoaderCircle size={11} className="spin" /> Computing current paths…</span>
                    : traceError ? <p className="wear-warning">Path preview: {traceError}</p>
                      : vegetationTrace ? <><strong>{format(vegetationTrace.pathCount, 0)} paths shown · {format(vegetationTrace.totalContactFaces, 0)} sliding faces</strong><span>{format(vegetationTrace.blockedInletCount, 0)} of {format(vegetationTrace.inletCount, 0)} entrance positions blocked</span>{vegetationTrace.truncated && <span>Representative path sample; contact shading covers the computed sliding region{vegetationTrace.contactPositions.length / 18 < vegetationTrace.totalContactFaces ? " with a display limit" : ""}.</span>}{vegetationTrace.totalContactFaces === 0 && <span>No sliding contact at this pose. Adjust the band or close the jaws.</span>}</>
                        : <span>Prepare the wear grid to preview paths.</span>}
                </div>}
                <p className="wear-note">Yellow paths follow computed routes; translucent sleeves show bundle diameter. Magenta marks all sliding contacts, including simultaneous contact with both rows. Contacts use conservative grid cells and may appear beyond a sleeve; finer column pitch improves precision. Green records vegetation wear already removed. Previewing does not wear the teeth.</p>
              </div>
              {snapshot && <dl className="wear-vegetation-metrics"><div className="wear-contact-measurement"><dt>Tooth contact · upper removed</dt><dd>{format(snapshot.contactRemovedUpperVolume)} {unit}³</dd></div><div className="wear-contact-measurement"><dt>Tooth contact · lower removed</dt><dd>{format(snapshot.contactRemovedLowerVolume)} {unit}³</dd></div><div className="wear-vegetation-measurement"><dt>Vegetation · upper removed</dt><dd>{format(snapshot.vegetation.removedUpperVolume)} {unit}³</dd></div><div><dt>Vegetation · lower removed</dt><dd>{format(snapshot.vegetation.removedLowerVolume)} {unit}³</dd></div><div><dt>Cumulative pull</dt><dd>{format(snapshot.vegetation.pullDistance, 3)} {unit}</dd></div><div><dt>Nominal recession</dt><dd>{format(snapshot.vegetation.effectiveRecession, 3)} {unit}</dd></div></dl>}
              <p className="wear-note">Total volume loss is geometric; the contact/vegetation split is estimated within each integration interval.</p>
            </details>
          </section>

          <section className="wear-section wear-display-section" hidden={panel !== "display"}>
            <h2>Inspect surfaces <Eye size={15} /></h2>
            <details className="wear-options"><summary>Contact mechanics check</summary>
              <p className="wear-note">Compare coupled elastic pressure at two resolutions using a known sphere contact and the archived three-tooth setup. This diagnostic leaves your current simulation untouched.</p>
              <a className="wear-text-button" href="?view=contact-check" target="_blank" rel="noreferrer">Open contact mechanics check ↗</a>
            </details>
            {!original && <p className="wear-note">Load a pair of tooth rows in Setup to inspect their surfaces.</p>}
            {original && <>
            {(reducedFood || repeatedSliding && (biteStop === "torque" || biteStop === "force") || displayedMap) && <label className="wear-field"><span>{reducedFood ? "Wear by source" : "Tooth contact map"}</span><select value={contactMetric} onChange={e => {
              setContactMetric(e.target.value as BiteContactMetric | "off"); setContactPick(null);
            }}>
              <option value="off">{reducedFood ? "Combined worn surface" : "Off · show wear colors"}</option>
              {(Object.keys(contactMetricLabels) as BiteContactMetric[]).filter(metric => isMechanismMetric(metric) === !!reducedFood).map(metric =>
                <option key={metric} value={metric}>{contactMetricLabels[metric]}</option>)}
            </select></label>}
            {(reducedFood || repeatedSliding || displayedMap) && contactMetric !== "off" && <p className="wear-note" role="status">
              {!lastSlidingBite?.reducedFood && lastSlidingBite?.foodWafer && "This map shows direct tooth-to-tooth contacts. The Run panel reports wafer torque and food abrasion. "}
              {isMechanismMetric(contactMetric) ? reducedFood === "dry" && contactMetric === "foodWear" ? "The no-food control has zero food abrasion. Select Direct tooth wear to locate material removed by tooth contact."
                : !lastReduced ? "Complete a bite to map cumulative enamel removal."
                : "Click a colored cell to see how much each source removed from the exposed surface. Each source uses one color scale across both rows."
                : !displayedMap ? slidingForce
                ? "Complete a bite to see pressure and sliding on the reopened teeth."
                : "In Setup → Tooth contact and wear, enable repeated sliding bites and choose total contact force or one-sided hinge torque as the reopening condition."
                : contactMetric === "repeats"
                ? `Counts bites in the highest 10% of contact pressures with at most ${HEAD_ON_MAX_SLIP} ${unit} of sliding and at most ${100 * HEAD_ON_MAX_TANGENTIAL_SHARE}% tangential travel while loaded. The latest pressure cutoff was ${format(displayedMap.pressureCutoff, 3)} N/${unit}². This descriptive count is recorded independently of the pressure wear rule.`
                : contactMetric === "pressureWear"
                ? "Color shows permanent recession perpendicular to each exposed surface from pressure wear on the last bite. Gray enamel had zero pressure-driven loss. With pressure wear off, the surface stays gray."
                : contactMetric === "pressure"
                ? "Color shows the highest local normal pressure on each loaded patch of the last bite. Gray enamel had no measured contact on that bite."
                : "Color shows tangential travel during loaded closing and reopening on the last bite. Gray enamel has no resolved sliding measurement for that bite."}
            </p>}
            <div className="wear-visibility" role="group" aria-label="Visible surfaces"><label><input type="checkbox" checked={showUpper} onChange={e => setShowUpper(e.target.checked)} /> Upper row</label><label><input type="checkbox" checked={showLower} onChange={e => setShowLower(e.target.checked)} /> Lower row</label>{surfaces && <label><input type="checkbox" checked={showOriginal} onChange={e => setShowOriginal(e.target.checked)} /> Overlay unworn rows</label>}</div>
            {snapshot?.slidingWear && !repeatedSliding && !dirty && <>
              <label className="wear-check"><input type="checkbox" checked={unloadedView} disabled={locked} onChange={event => {
                setBusy(true); setError(""); post({ type: "sliding-surface-view", unloaded: event.target.checked });
              }} /> Show unloaded worn surfaces</label>
              <p className="wear-note">Inspect permanent wear with the elastic compression released. Hide one row to see the facets on the other. At the loaded jaw position, the relaxed surfaces can overlap.</p>
            </>}
            {panel === "display" && preparedStroke && previewPose && !activeBundle && <details className="wear-options"><summary>Jaw motion preview</summary>
              <HingeMotionControls pose={previewPose} fraction={motionFraction} onFraction={previewHingeMotion}
                unit={unit} prepared worn={hasWornSurfaces} lastPeak={preparedStroke.slidingBites?.peakClosure} />
              {wantsWaferPreview && <p className="wear-note">Using the hinge controls exits the wafer preview without changing wear.</p>}
            </details>}
            <details className="wear-options"><summary>Lighting and shading</summary>
              <label className="wear-field"><span>Surface shading</span><select value={shading} onChange={e => setShading(e.target.value as WearShading)}><option value="basic">Basic · soft shape lighting</option><option value="relief">Relief · directional lighting</option><option value="studio">Soft studio · original lighting</option></select></label>
              {shading === "basic" && <p className="wear-note">Soft lights follow your view to reveal slopes without cast shadows. Ambient occlusion adds shading in grooves and contacts. Turn it off for the fastest view.</p>}
              {shading !== "studio" && <>
                <label className="wear-check"><input type="checkbox" checked={ambientOcclusion} onChange={e => setAmbientOcclusion(e.target.checked)} /> Ambient occlusion · show cavities</label>
                <div className="wear-shading-controls">
                {shading === "relief" && <label><span>Light direction <strong>{lightAngle}°</strong></span><input aria-label="Light direction" type="range" min={0} max={360} step={5} value={lightAngle} onChange={e => setLightAngle(Number(e.target.value))} /></label>}
                {ambientOcclusion && <label><span>Cavity contrast <strong>{cavityStrength.toFixed(1)}</strong></span><input aria-label="Cavity contrast" type="range" min={0} max={2} step={0.1} value={cavityStrength} onChange={e => setCavityStrength(Number(e.target.value))} /></label>}
                </div>
              </>}
            </details>
            <details className="wear-options"><summary>Export wear results</summary>
            {!snapshot || dirty ? <p className="wear-note">Prepare the wear grid and run the simulation to export the worn rows.</p> : <>
            <div className="wear-export-buttons">{(["upper", "lower"] as const).map(row => <button key={row} className="wear-secondary" disabled={!snapshot || locked || dirty} onClick={() => { setBusy(true); setError(""); post({ type: "export", row }); }}><ArrowDownToLine size={14} />{row === "upper" ? "Upper" : "Lower"} PLY</button>)}</div>
            <button className="wear-text-button" disabled={!snapshot || locked || dirty || !!forceError} onClick={exportReport}><ArrowDownToLine size={13} /> Download run settings & measurements</button>
            <p className="wear-note">{snapshot?.slidingWear ? "The PLY files record permanent wear at the current jaw pose with elastic compression released." : "The PLY files contain the sampled rows in their current assembly pose."}</p>
            </>}
            </details>
            {panel === "display" && setupExportControls}
            </>}
          </section>
          <section className="wear-section wear-performance" hidden={(panel !== "run" && panel !== "setup") || !original}>
            <details className="wear-compute wear-options"><summary>{panel === "setup" ? "Advanced computation" : "Performance"}</summary>
              {panel === "setup" && <label className="wear-field"><span>Computation</span><select value={compute.preference} disabled={locked || traceLoading || compute.backend === "initializing"} onChange={e => changeCompute(e.target.value as ComputePreference)}><option value="auto">Automatic · GPU when available</option><option value="cpu">CPU reference</option></select></label>}
              <div className={`wear-compute-status ${compute.backend}`} role="status" aria-live="polite">
                <strong>{computeSwitching || compute.backend === "initializing" ? <><LoaderCircle size={11} className="spin" /> Checking compute backend…</> : compute.backend === "webgpu" ? "GPU + CPU" : compute.preference === "cpu" ? "CPU reference" : "CPU fallback"}</strong>
                {!computeSwitching && compute.backend !== "initializing" && <>
                  <span>{compute.backend === "webgpu" ? `GPU: ${gpuStages.join(", ") || "no active stages"}. CPU: ${cpuStages.join(", ")}.` : reducedFood ? "The bite solver runs in WebAssembly on the CPU. Surface generation also runs on the CPU." : hinged ? "Arc sampling, contact wear and mesh generation on CPU." : "Wear, routing, and surface generation on CPU."}</span>
                  {compute.label && <span className="wear-compute-device">{compute.label}</span>}
                  {compute.reason && <span>{compute.reason}</span>}
                </>}
              </div>
              {timings && <div className="wear-compute-timings"><span>Last geometry update</span><dl><div><dt>Solve</dt><dd>{duration(timings.solveMs)}</dd></div><div><dt>Surfaces</dt><dd>{duration(timings.meshMs)}</dd></div><div><dt>Paths</dt><dd>{duration(timings.previewMs)}</dd></div></dl></div>}
              <p className="wear-note">{panel === "setup" ? "Switch while idle to compare backends. The current worn geometry is preserved." : "Change the compute backend in Setup → Advanced computation."}</p>
            </details>
          </section>
        </aside>

        <section className="wear-results" aria-label="Wear measurements" hidden={!snapshot}>
          <div className="wear-progress-block"><div><span className="wear-eyebrow">{progressLabel}</span><strong>{format(percent, 0)}<small>%</small></strong></div><div className="wear-progress-track"><i style={{ width: `${percent}%` }} /></div><p>{repeatedSliding ? `${format(progressValue, 0)} / ${format(progressTarget, 0)} bites` : fixedJaw ? `${format(cumulativePull, 3)} / ${format(pullTarget, 3)} ${unit} vegetation pull · jaw held at ${format(closure, 3)} ${unit}` : `${format(closure, 3)} / ${snapshot ? format(target, 3) : "—"} ${unit} ${hinged ? "rear-tooth arc" : "closure"}`}</p></div>
          <Metric label="Upper removed" value={format(snapshot?.removedUpperVolume)} unit={`${unit}³`} color="upper" />
          <Metric label="Lower removed" value={format(snapshot?.removedLowerVolume)} unit={`${unit}³`} color="lower" />
          {repeatedSliding ? <Metric label="Last bite peak closure" value={format(lastSlidingBite?.peakClosure, 3)} unit={unit} />
            : <Metric label={hinged ? "Direct contact across closing arcs" : gaussianPrepared ? "Projected direct contact" : "Projected contact"} value={format(snapshot?.contactArea)} unit={`${unit}²`} />}
          <div className="wear-chart"><span>Removed volume / {repeatedSliding ? "bite count" : fixedJaw ? "vegetation pull" : "closure"}</span><WearChart history={history} cycles={repeatedSliding} vegetation={fixedJaw} /></div>
        </section>
      </main>
      <footer className={`wear-status ${error ? "has-error" : ""}`} role="status" aria-live="polite"><span>{busy ? <LoaderCircle size={14} className="spin" /> : <i className={error ? "error-dot" : "status-dot"} />}{error || status}</span>{workerFailed && <button className="wear-secondary" onClick={() => window.location.reload()}>Restart app</button>}{busy && progress > 0 && progress < 1 && <strong>{Math.round(progress * 100)}%</strong>}{warnings.length > 0 && <details><summary>{warnings.length} geometry note{warnings.length > 1 ? "s" : ""}</summary><div>{warnings.map((warning, i) => <p key={i}>{warning}</p>)}</div></details>}</footer>
    </div>
  );
}

function NumberField({ label, value, suffix, onChange, ...props }: { label: string; value: number; suffix: string; onChange: (value: number) => void; disabled?: boolean; min?: number; max?: number; step: string }) {
  return <label className="wear-field"><span>{label}</span><div className="wear-number"><input type="number" value={Number.isFinite(value) ? value : ""} onChange={e => onChange(e.target.value === "" ? NaN : Number(e.target.value))} {...props} /><small>{suffix}</small></div></label>;
}
function Metric({ label, value, unit, color }: { label: string; value: string; unit: string; color?: string }) {
  return <div className="wear-metric"><span>{color && <i className={color} />}{label}</span><strong>{value} <small>{unit}</small></strong></div>;
}
function WearChart({ history, cycles = false, vegetation = false }: { history: HistoryPoint[]; cycles?: boolean; vegetation?: boolean }) {
  const x = (p: HistoryPoint) => vegetation ? p.vegetationPull : p.slidingBites?.completedBites ?? p.closure;
  // Cumulative volumes and the horizontal progress variable are monotone.
  const last = history.at(-1);
  const maxX = Math.max(1e-9, last ? x(last) : 0);
  const maxY = Math.max(1e-9, last?.upper ?? 0, last?.lower ?? 0);
  const stride = Math.ceil(history.length / 400);
  const plotted = stride > 1 ? history.filter((_, i) => i % stride === 0 || i === history.length - 1) : history;
  const path = (key: "upper" | "lower") => plotted.map((p, i) => `${i ? "L" : "M"}${4 + x(p) / maxX * 192},${47 - p[key] / maxY * 40}`).join(" ");
  return <svg viewBox="0 0 200 52" role="img" aria-label={`Removed volume versus ${cycles ? "bite count" : vegetation ? "vegetation pull" : "closure"}, cream for upper and teal for lower`}><path d="M4 7H196 M4 27H196 M4 47H196" stroke="#dce4e8" strokeWidth="1" fill="none" />{history.length > 1 && <><path d={path("upper")} stroke="#b59865" strokeWidth="3" fill="none" /><path d={path("lower")} stroke="#178d87" strokeWidth="1.5" strokeDasharray="4 2" fill="none" /></>}</svg>;
}

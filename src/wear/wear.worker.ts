import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { advanceWearAsync, getWearSnapshot, prepareWear, pullVegetationAsync, type VegetationSettings, type WearGeometry, type WearSnapshot, type WearState } from "./engine";
import { type VegetationTrace } from "./slidingVegetation";
import { WearComputeBackend } from "./computeBackend";
import { encodeWearPly } from "./export";
import type { MeshSource, SourceInfo, WearMode, WearRequest, WearResponse } from "./protocol";
import { identityUpperSetupPose, isValidUpperSetupPose, transformUpperGeometry } from "./upperPose";
import { advanceBiteCycle, emptyBiteCycleMetrics, validateBiteCycleSettings, type BiteCycleMetrics } from "./biteCycles";
import { bakeCrownRow, createCrownRows, crownRowPitch, spaceCrownRows, identityCrownRotations, indexCrownGeometry, isValidCrownRotations, type CrownRowLayout } from "./crownRows";
import { createCrownSpacingChecker } from "./crownSpacing";
import {
  advanceHingeWear, hingeSnapshot, hingeWorldGeometry,
  type HingeClosureSettings, type HingeWearState,
} from "./hingeClosure";
import { rearLowerReference } from "./hingeReference";
import { makeUpperTipFrames } from "./upperTipPreview";
import { advanceSlidingBite, getBiteContactTracker, loadedSlidingWearState, validateHeadOnWear, validateSlidingForceStop } from "./slidingWear";
import { buildContactMap, buildRemovalMap } from "./contactMap";
import { createReducedFoodRun, createReducedFoodPreview, loadReducedFoodModule, type ReducedWearLedger } from "./reducedFood";
import { normalizeBundleVariation } from "./reducedBundle";
import { normalizeReducedFoodMaterial, normalizeReducedFoodLaw } from "./reducedFoodMaterial";
import {prepareFoodHingeWear,normalizeFoodContactResolution,type FoodContactResolution} from "./foodSubcells";
import { nextGeometricWearRequest, sameHeadOnWear, sameSlidingForce, type GeometricRunSettings } from "./runControl";
import { sameFoodWafer, validateFoodWafer } from "./foodWafer";

let sources: [WearGeometry, WearGeometry] | undefined;
let info: [SourceInfo, SourceInfo] | undefined;
let crownRows: [CrownRowLayout, CrownRowLayout] | undefined;
let state: WearState | undefined;
let unloadedView = false;
let traceSettings: VegetationSettings | undefined;
let traceRequestId = 0;
let settings = {
  spacing: 0.5, autoOpen: true, startingGap: null as number | null, contactSpread: 0, chipThickness: 0, slidingWear: false,
  foodContactResolution: "standard" as FoodContactResolution,
  upperPose: identityUpperSetupPose(), lowerPose: identityUpperSetupPose(),
  crownRotations: identityCrownRotations(), crownPitch: 0,
  mode: "geometric" as WearMode, hinge: undefined as HingeClosureSettings | undefined,
};
const checkCrownSpacing = createCrownSpacingChecker();
let cycle: BiteCycleMetrics | undefined;
let slidingBites: WearSnapshot["slidingBites"];
let reducedRun: ReturnType<typeof createReducedFoodRun> | undefined;
let reducedLedger: ReducedWearLedger | undefined;
let reducedConfig = "";

function clearBiteHistory() {
  slidingBites = undefined;
  reducedRun = undefined;
  reducedLedger = undefined;
  reducedConfig = "";
}
const send = (message: WearResponse, transfer: Transferable[] = []) => self.postMessage(message, { transfer });
const compute = new WearComputeBackend(status => send({ type: "compute-status", status }));

async function readSource(source: MeshSource): Promise<[WearGeometry, SourceInfo]> {
  let buffer: ArrayBuffer;
  if (source.file) buffer = await source.file.arrayBuffer();
  else {
    const response = await fetch(source.url!);
    if (!response.ok || response.headers.get("content-type")?.includes("text/html")) {
      throw new Error(`Cannot load ${source.name}. Check the connection and try again, or import your own aligned pair.`);
    }
    buffer = await response.arrayBuffer();
  }
  const ext = source.name.split(".").pop()?.toLowerCase();
  const geometry = ext === "ply" ? new PLYLoader().parse(buffer)
    : ext === "stl" ? new STLLoader().parse(buffer) : null;
  if (!geometry) throw new Error("Choose a triangle PLY or STL file.");
  try {
    const attribute = geometry.getAttribute("position");
    if (!attribute || attribute.count < 3 || attribute.itemSize !== 3) throw new Error(`${source.name} has no triangle positions.`);
    const positions = new Float32Array(attribute.array);
    const indices = geometry.index ? new Uint32Array(geometry.index.array) : undefined;
    const corners = indices?.length ?? attribute.count;
    if (corners < 3 || corners % 3) throw new Error(`${source.name} must contain complete triangles.`);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
      if (!Number.isFinite(positions[i])) throw new Error(`${source.name} contains invalid coordinates.`);
      const axis = i % 3;
      min[axis] = Math.min(min[axis], positions[i]);
      max[axis] = Math.max(max[axis], positions[i]);
    }
    if (indices?.some(index => index >= attribute.count)) throw new Error(`${source.name} has invalid triangle indices.`);
    // A PLY point cloud has positions but no faces; don't reinterpret its points as triangles.
    if (ext === "ply" && !indices) {
      const header = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(65536, buffer.byteLength))).split("end_header")[0];
      if (!/element face [1-9]\d*/.test(header)) throw new Error(`${source.name} is a point cloud. A closed triangle surface is required.`);
    }
    return [{ positions, indices }, { name: source.name, vertices: attribute.count, triangles: corners / 3, min, max }];
  } finally { geometry.dispose(); }
}

function loaded() {
  const span = Math.max(...[0, 2].map(a => Math.max(info![0].max[a], info![1].max[a]) - Math.min(info![0].min[a], info![1].min[a])));
  send({ type: "loaded", upper: sources![0], lower: sources![1], info: info!, suggestedSpacing: Number((span / 400).toPrecision(2)), crownRows });
}

function isHinged(solid: WearState): solid is HingeWearState {
  return "hinge" in solid;
}

async function meshForOutput(solid: WearState, row: "upper" | "lower") {
  const mesh = await compute.mesh(solid, row);
  return isHinged(solid) ? hingeWorldGeometry(solid, mesh, row) : mesh;
}

async function displaySurfaces(solid: WearState, unloaded: boolean) {
  const visible = solid.slidingWear && !unloaded ? loadedSlidingWearState(solid) : solid;
  const upper = await meshForOutput(visible, "upper");
  const lower = await meshForOutput(visible, "lower");
  const transfer = [upper.positions.buffer, upper.colors.buffer, upper.normals.buffer,
    lower.positions.buffer, lower.colors.buffer, lower.normals.buffer];
  return { upper, lower, transfer };
}

function runSnapshot(solid: WearState) {
  const snapshot = getWearSnapshot(solid);
  if (slidingBites) snapshot.slidingBites = slidingBites;
  return snapshot;
}

async function frame(solveMs = 0, samples?: WearSnapshot[]) {
  if (!state) throw new Error("Prepare the wear grid first.");
  const solid = state;
  const meshStart = performance.now();
  const { upper, lower, transfer } = await displaySurfaces(solid, unloadedView);
  const meshMs = performance.now() - meshStart, previewStart = performance.now();
  let trace: VegetationTrace | undefined;
  if (traceSettings && settings.mode === "geometric" && !isHinged(solid)) {
    try { trace = await compute.trace(solid, traceSettings); }
    catch (error) {
      send({ type: "trace-error", requestId: traceRequestId, message: error instanceof Error ? error.message : String(error) });
      traceSettings = undefined;
    }
  }
  if (trace) transfer.push(trace.pathPositions.buffer, trace.contactPositions.buffer);
  const tracker = slidingBites?.slidingForce && getBiteContactTracker(solid);
  const contactMap = reducedLedger && slidingBites && isHinged(solid)
    ? buildRemovalMap(solid, reducedLedger, slidingBites.completedBites)
    : tracker && slidingBites ? buildContactMap(solid, tracker, slidingBites.completedBites) : undefined;
  if (contactMap) {
    for (const row of [contactMap.upper, contactMap.lower]) {
      transfer.push(row.corners.buffer, row.pressure.buffer, row.slip.buffer, row.pressureWear.buffer, row.repeats.buffer, row.unresolved.buffer);
      if (row.foodWear && row.directWear) transfer.push(row.foodWear.buffer, row.directWear.buffer);
    }
  }
  const hinge = isHinged(solid) ? {
    origin: solid.hinge.origin,
    rearPoint: solid.hinge.rearPoint,
    referenceRadius: solid.hinge.referenceRadius,
    angleDegrees: ((solid.closure - solid.initialOpening) / solid.hinge.referenceRadius) * 180 / Math.PI,
  } : undefined;
  send({
    type: "frame", upper, lower, grid: solid.grid, mode: settings.mode, cycle, hinge, unloadedView, contactMap,
    snapshot: samples?.at(-1) ?? runSnapshot(solid),
    intermediateSnapshots: samples?.slice(0, -1),
    warnings: [...solid.warnings, ...(cycle?.warnings ?? [])],
    preparation: {
      autoOpen: settings.autoOpen, startingGap: settings.startingGap, upperPose: settings.upperPose,
      baseSpacing: settings.spacing, effectiveSpacing: solid.grid.spacing, foodContactResolution: settings.foodContactResolution,
      lowerPose: settings.lowerPose, crownRotations: settings.crownRotations, crownPitch: settings.crownPitch,
      hinge: settings.hinge,
    },
    trace, traceRequestId: trace ? traceRequestId : undefined,
    timings: { solveMs, meshMs, previewMs: performance.now() - previewStart },
  }, transfer);
}

// GPU work yields to the worker event loop. Serialize commands so reset, preview,
// export and mode changes cannot overtake a partially completed wear transaction.
let pending = compute.setPreference("auto");
let runGeneration = 0;
self.onmessage = (event: MessageEvent<WearRequest>) => {
  const message = event.data;
  // A pause only sets a stop flag. The active transaction owns the solid and
  // always returns its finished geometry, even if pause arrives during meshing.
  if (message.type === "pause-hinge") {
    runGeneration++;
    return;
  }
  const generation = runGeneration;
  pending = pending.then(() => handleMessage(message, generation));
};
async function handleMessage(message: Exclude<WearRequest, { type: "pause-hinge" }>, generation: number) {
  try {
    switch (message.type) {
      case "compute": await compute.setPreference(message.preference); break;
      case "load": {
        send({ type: "progress", fraction: 0.05, message: "Reading toothrow surfaces…" });
        const rows = await Promise.all(message.sources.map(readSource));
        // The file names do not identify anatomy; use Y centre and expose Swap in the GUI.
        rows.sort((a, b) => (b[1].min[1] + b[1].max[1]) - (a[1].min[1] + a[1].max[1]));
        const nextSources: [WearGeometry, WearGeometry] = message.kind === "crowns"
          ? [indexCrownGeometry(rows[0][0]), indexCrownGeometry(rows[1][0])]
          : [rows[0][0], rows[1][0]];
        const nextLayouts = message.kind === "crowns" ? createCrownRows(...nextSources) : undefined;
        sources = nextSources;
        crownRows = nextLayouts;
        info = rows.map(([geometry, sourceInfo], row) => nextLayouts ? {
          ...sourceInfo, min: nextLayouts[row].min, max: nextLayouts[row].max,
          vertices: nextSources[row].positions.length / 3 * 6 + nextLayouts[row].base.positions.length / 3,
          triangles: (geometry.indices?.length ?? geometry.positions.length / 3) / 3 * 6 + 12,
        } : sourceInfo) as [SourceInfo, SourceInfo];
        state = undefined;
        cycle = undefined;
        clearBiteHistory();
        traceSettings = undefined;
        settings.upperPose = identityUpperSetupPose();
        settings.startingGap = null;
        settings.hinge = undefined;
        settings.lowerPose = identityUpperSetupPose();
        settings.crownRotations = identityCrownRotations();
        settings.crownPitch = crownRows ? crownRowPitch(crownRows[0]) : 0;
        loaded();
        break;
      }
      case "swap": {
        if (!sources || !info) throw new Error("Load two toothrows first.");
        settings.startingGap = null;
        settings.hinge = undefined;
        sources = [sources[1], sources[0]];
        info = [info[1], info[0]];
        if (crownRows) crownRows = [crownRows[1], crownRows[0]];
        state = undefined;
        cycle = undefined;
        clearBiteHistory();
        traceSettings = undefined;
        settings.upperPose = identityUpperSetupPose();
        settings.lowerPose = identityUpperSetupPose();
        settings.crownRotations = identityCrownRotations();
        settings.crownPitch = crownRows ? crownRowPitch(crownRows[0]) : 0;
        loaded();
        break;
      }
      case "crown-check": {
        try {
          if (!sources || !crownRows) throw new Error("Load single-crown rows first.");
          send({ type: "crown-check", requestId: message.requestId, result: checkCrownSpacing(sources, message.rotations, message.pitch) });
        } catch (error) {
          send({ type: "crown-check-error", requestId: message.requestId, message: error instanceof Error ? error.message : String(error) });
        }
        break;
      }
      case "prepare":
      case "reset": {
        if (!sources || !info) throw new Error("Load two toothrows first.");
        const nextSettings: typeof settings = message.type === "reset" ? settings : {
          spacing: message.spacing, autoOpen: message.autoOpen, mode: message.mode ?? "geometric", hinge: message.hinge,
          startingGap: message.mode === "cycles" ? null : message.startingGap ?? null,
          contactSpread: message.mode === "cycles" ? 0 : message.contactSpread ?? 0,
          chipThickness: message.mode === "cycles" ? 0 : message.chipThickness ?? 0,
          slidingWear: message.slidingWear ?? false,
          foodContactResolution: normalizeFoodContactResolution(message.foodContactResolution),
          upperPose: message.upperPose ?? identityUpperSetupPose(), lowerPose: message.lowerPose ?? identityUpperSetupPose(),
          crownRotations: message.crownRotations ?? identityCrownRotations(),
          crownPitch: message.crownPitch ?? (crownRows ? crownRowPitch(crownRows[0]) : 0),
        };
        if (nextSettings.slidingWear && nextSettings.mode !== "geometric") throw new Error("Tooth sliding wear requires geometric jaw closure.");
        if (nextSettings.hinge && nextSettings.mode !== "geometric") throw new Error("Hinged closure requires the geometric wear model.");
        if (nextSettings.hinge && nextSettings.chipThickness !== 0) throw new Error("Set thin-wall chipping to zero for hinged closure.");
        if (nextSettings.foodContactResolution === "refined" && (!nextSettings.hinge || !nextSettings.slidingWear))
          throw new Error("Refined food contact requires a hinged repeated-bite grid.");
        if (!isValidUpperSetupPose(nextSettings.upperPose)) throw new Error("Upper setup translation and rotation must contain finite X, Y and Z values within representable model coordinates.");
        if (!isValidUpperSetupPose(nextSettings.lowerPose)) throw new Error("Lower setup translation and rotation must contain finite X, Y and Z values within representable model coordinates.");
        if (!isValidCrownRotations(nextSettings.crownRotations)) throw new Error("Crown rotations must contain finite X, Y and Z angles for both rows.");
        if (crownRows && !checkCrownSpacing(sources, nextSettings.crownRotations, nextSettings.crownPitch).clear) {
          throw new Error("Neighboring crowns intersect or lack verified clearance. Increase Tooth spacing or use Space teeth to clear before preparing.");
        }
        const nextRows = crownRows ? spaceCrownRows(crownRows, nextSettings.crownPitch) : undefined;
        const pivots = (nextRows ?? info).map(row => row.min.map((value, axis) => value + (row.max[axis] - value) / 2) as [number, number, number]);
        // Always start from the raw source when changing or resetting the closure path.
        const rowGeometry = sources.map((source, row) => nextRows ? bakeCrownRow(source, nextRows[row], nextSettings.crownRotations[row]) : source);
        const upper = transformUpperGeometry(rowGeometry[0], nextSettings.upperPose, pivots[0]);
        const lower = transformUpperGeometry(rowGeometry[1], nextSettings.lowerPose, pivots[1]);
        const preparation = {
          spacing: nextSettings.spacing, autoOpen: nextSettings.autoOpen, startingGap: nextSettings.startingGap,
          contactSpread: nextSettings.contactSpread, chipThickness: nextSettings.chipThickness, slidingWear: nextSettings.slidingWear,
          onProgress: (fraction: number, stage: string) => send({ type: "progress", fraction, message: stage }),
        };
        if (nextSettings.hinge) {
          const rearPoint = rearLowerReference(info[1], nextRows?.[1], nextSettings.lowerPose);
          state = prepareFoodHingeWear(upper, lower, preparation, nextSettings.hinge, rearPoint, nextSettings.foodContactResolution);
          traceSettings = undefined;
        } else {
          state = prepareWear(upper, lower, preparation);
          if (nextSettings.slidingWear) traceSettings = undefined;
        }
        cycle = nextSettings.mode === "cycles" ? emptyBiteCycleMetrics() : undefined;
        if (nextSettings.mode === "cycles") {
          // A single common closed pose for the entire row. Subsequent cycles use
          // hinge motion and compliant load sharing, never per-tooth seating.
          state.closure = state.firstContactClosure;
          traceSettings = undefined;
        }
        settings = { ...nextSettings, upperPose: {
          translation: [...nextSettings.upperPose.translation], rotation: [...nextSettings.upperPose.rotation],
        }, lowerPose: {
          translation: [...nextSettings.lowerPose.translation], rotation: [...nextSettings.lowerPose.rotation],
        }, crownRotations: [[...nextSettings.crownRotations[0]], [...nextSettings.crownRotations[1]]] };
        unloadedView = false;
        clearBiteHistory();
        await frame();
        break;
      }
      case "cycles": {
        if (!state || settings.mode !== "cycles") throw new Error("Prepare a grid in repeated bite-cycle mode first.");
        if (!Number.isInteger(message.count) || message.count < 1 || message.count > 100) throw new Error("Request 1–100 bite cycles per batch.");
        validateBiteCycleSettings(message.settings);
        const started = performance.now();
        for (let i = 0; i < message.count; i++) {
          send({ type: "progress", fraction: i / message.count, message: `Solving bite cycle ${(cycle?.completedCycles ?? 0) + 1}…` });
          cycle = await advanceBiteCycle(state, message.settings, cycle?.completedCycles ?? 0, {
            evaluate: input => compute.evaluateBiteContacts(input),
            applyWear: (solid, contacts) => compute.applyContactWear(solid, contacts),
            mesh: (solid, row) => compute.mesh(solid, row),
            onProgress: (done, total) => send({ type: "progress", fraction: (i + done / total) / message.count,
              message: `Bite ${(cycle?.completedCycles ?? 0) + 1}: resolving phase ${done} of ${total}…` }),
          });
        }
        await frame(performance.now() - started);
        break;
      }
      case "advance": {
        if (!state) throw new Error("Prepare the wear grid first.");
        if (slidingBites) throw new Error("Reset the wear grid before switching from repeated bites to a single closing stroke.");
        if (settings.mode !== "geometric") throw new Error("Progressive closure is available in geometric mode.");
        if (settings.slidingWear && message.vegetation) throw new Error("Turn off tooth sliding wear before running vegetation abrasion.");
        const started = performance.now();
        if (isHinged(state)) {
          if (message.vegetation) throw new Error("Vegetation abrasion requires a linear or fixed jaw.");
          advanceHingeWear(state, message.target, message.share);
        } else {
          await advanceWearAsync(state, message.target, message.share, message.vegetation, (solid, settings) => compute.collectContacts(solid, settings), compute);
        }
        await frame(performance.now() - started);
        break;
      }
      case "hinge-run": {
        if (slidingBites) throw new Error("Reset the wear grid before switching from repeated bites to a single closing stroke.");
        if (!state || !isHinged(state) || settings.mode !== "geometric")
          throw new Error("Prepare a geometric hinge grid before running hinged wear.");
        if (!Number.isFinite(message.target) || message.target < state.closure ||
            !Number.isFinite(message.step) || message.step <= 0 ||
            !Number.isFinite(message.share) || message.share < 0 || message.share > 1)
          throw new Error("Use a valid stop distance, positive closure increment and wear share.");
        const run: GeometricRunSettings = { jawMotion: "hinge", target: message.target,
          step: message.step, share: message.share, pullTarget: 0, pullStep: 0 };
        const steps: WearSnapshot[] = [];
        let solveMs = 0;
        const sliceStart = performance.now();
        let next = nextGeometricWearRequest(hingeSnapshot(state), run);
        // Contact uses only the updated material intervals. Keep each measured
        // increment for history and build the display geometry once per slice.
        while (generation === runGeneration && next?.type === "advance") {
          const started = performance.now();
          advanceHingeWear(state, next.target, message.share);
          const snapshot = hingeSnapshot(state);
          solveMs += performance.now() - started;
          steps.push(snapshot);
          next = nextGeometricWearRequest(snapshot, run);
          if (!next || steps.length >= 12 || performance.now() - sliceStart >= 150) break;
          // Give the separate pause message a turn before starting another increment.
          await new Promise<void>(resolve => setTimeout(resolve, 0));
        }
        await frame(solveMs, steps);
        break;
      }
      case "sliding-bites": {
        if (!state?.slidingWear || settings.mode !== "geometric")
          throw new Error("Prepare a sliding wear grid before running repeated sliding bites.");
        if (state.closure !== 0) throw new Error("Reset the wear grid to start repeated bites from the prepared opening.");
        const { target, share, stopAfter, slidingForce, headOnWear, foodWafer } = message;
        if (!(target > 0) || !Number.isFinite(target) || !Number.isFinite(share) || share < 0 || share > 1 ||
            !Number.isSafeInteger(stopAfter) || stopAfter < 1)
          throw new Error("Use a positive closure limit, a wear share from zero to one and a positive whole number of bites.");
        if (slidingForce !== undefined) validateSlidingForceStop(slidingForce);
        if (message.reducedFood) {
          if (!isHinged(state) || !slidingForce?.targetTorque || share !== .5 || headOnWear || foodWafer)
            throw new Error("Leaf bundle comparisons require hinge torque, equal wear resistance and exclusive use of the bundle contact model.");
          if (slidingBites && !reducedRun) throw new Error("Prepare a fresh grid for the leaf bundle comparison.");
          const options = {
            food: message.reducedFood === "bundle", feedCenter: message.reducedFoodCenter,
            bundleVariation: normalizeBundleVariation(message.reducedBundleVariation),
            material: normalizeReducedFoodMaterial(message.reducedFoodMaterial),
            foodLaw: normalizeReducedFoodLaw(message.reducedFoodLaw),
            maxClosureMm: target, torqueNm: slidingForce.targetTorque/1000, stiffnessNPerMm3: slidingForce.contactStiffness,
          };
          const key = JSON.stringify(options);
          if (reducedRun && key !== reducedConfig)
            throw new Error("Reset the grid before changing the leaf bundle or its bite settings.");
          const started = performance.now();
          if (!reducedRun) {
            reducedRun = createReducedFoodRun(state,options,await loadReducedFoodModule());
            reducedConfig = key;
          }
          const history: WearSnapshot[] = [];
          while (generation === runGeneration && (slidingBites?.completedBites ?? 0) < stopAfter) {
            if (slidingBites?.reducedFood && slidingBites.foodRoutingLimited) break;
            const result = reducedRun.step();
            state = result.state;
            reducedLedger = result.surfaceLedger;
            slidingBites = {
              completedBites: result.bite, requestedClosure: target, upperShare: share, slidingForce,
              peakClosure: result.stopClosureMm, initialClosureMm: result.initialClosureMm,
              contactLimited: result.torqueLimited, limitReason: result.torqueLimited ? "torque" : undefined,
              reversalForce: result.directN, reversalTorque: result.torqueNm*1000, stalled: false,
              reducedFood: message.reducedFood, mechanismVolumes: result.volumes, upperFoodN: result.upperFoodN, lowerFoodN: result.lowerFoodN,
              foodRoutingLimited: result.routingLimited,
              foodPackingContact: result.foodPackingContact,
              foodTransport: result.transport,
              foodLaw:result.foodLaw,effectiveFood:result.effectiveFood,
            };
            if (result.bite > 0 && result.bite % 10 ** Math.floor(Math.log10(result.bite)) === 0) history.push(runSnapshot(state));
            if (result.routingLimited || result.bite >= stopAfter || performance.now()-started >= 500) break;
            await new Promise<void>(resolve => setTimeout(resolve, 0));
          }
          if (!history.length || history.at(-1)?.slidingBites !== slidingBites) history.push(runSnapshot(state));
          await frame(performance.now()-started,history);
          break;
        }
        if (reducedRun) throw new Error("Reset the grid before switching to a different bite model.");
        if (slidingForce?.targetTorque !== undefined && !isHinged(state))
          throw new Error("A hinge torque limit requires a prepared hinged jaw.");
        if (headOnWear !== undefined) validateHeadOnWear(headOnWear, slidingForce);
        if (foodWafer !== undefined) {
          if (slidingForce?.targetTorque === undefined) throw new Error("A food wafer requires a hinge torque limit.");
          validateFoodWafer(foodWafer);
        }
        const sliceStart = performance.now();
        const history: WearSnapshot[] = [];
        let solveMs = 0, lastYield = sliceStart;
        while (generation === runGeneration && (slidingBites?.completedBites ?? 0) < stopAfter) {
          if (slidingBites?.stalled && slidingBites.requestedClosure === target && slidingBites.upperShare === share &&
              sameSlidingForce(slidingBites.slidingForce, slidingForce) && sameHeadOnWear(slidingBites.headOnWear, headOnWear) &&
              sameFoodWafer(slidingBites.foodWafer, foodWafer)) break;
          if (!foodWafer && !state.columns.some(column => column.upperStart < column.upper.length && column.lowerEnd >= 0)) break;
          const started = performance.now();
          const result = advanceSlidingBite(state, target, share, slidingForce, { headOnWear, foodWafer, trackContacts: !!slidingForce });
          const now = performance.now();
          solveMs += now - started;
          slidingBites = {
            ...result, completedBites: (slidingBites?.completedBites ?? 0) + 1, requestedClosure: target, upperShare: share,
            ...(slidingForce && { slidingForce: { ...slidingForce } }),
          };
          // Capture the early transient even if an entire short run fits in
          // one display frame. Decade spacing bounds history on long runs.
          const done = slidingBites.completedBites;
          if (done % 10 ** Math.floor(Math.log10(done)) === 0) history.push(runSnapshot(state));
          if (result.stalled || slidingBites.completedBites >= stopAfter || now - sliceStart >= 350) break;
          // Sample an open pose only after a whole bite. Poll pause between bites
          // without paying for a new display mesh or timer on every fast stroke.
          if (now - lastYield >= 16) {
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            lastYield = performance.now();
          }
        }
        if (!history.length || history.at(-1)?.slidingBites !== slidingBites) history.push(runSnapshot(state));
        await frame(solveMs, history);
        break;
      }
      case "vegetation": {
        if (!state) throw new Error("Prepare the wear grid first.");
        if (settings.slidingWear) throw new Error("Turn off tooth sliding wear before running vegetation abrasion.");
        if (isHinged(state)) throw new Error("Vegetation abrasion requires a linear or fixed jaw.");
        if (settings.mode !== "geometric") throw new Error("Vegetation abrasion is available in geometric mode.");
        const started = performance.now();
        await pullVegetationAsync(state, message.distance, message.settings, (solid, settings) => compute.collectContacts(solid, settings), compute);
        await frame(performance.now() - started);
        break;
      }
      case "trace": {
        try {
          if (!state) throw new Error("Prepare the wear grid to view vegetation paths.");
          if (settings.slidingWear) throw new Error("Turn off tooth sliding wear to view vegetation paths.");
          if (isHinged(state)) throw new Error("Vegetation paths require a linear or fixed jaw.");
          if (settings.mode !== "geometric") throw new Error("Vegetation paths are available in geometric mode.");
          const trace = await compute.trace(state, message.settings);
          traceSettings = { ...message.settings }; traceRequestId = message.requestId;
          send({ type: "trace", requestId: message.requestId, trace, closure: state.closure }, [trace.pathPositions.buffer, trace.contactPositions.buffer]);
        } catch (error) {
          traceSettings = undefined;
          send({ type: "trace-error", requestId: message.requestId, message: error instanceof Error ? error.message : String(error) });
        }
        break;
      }
      case "trace-off": traceSettings = undefined; break;
      case "reduced-food-preview": {
        try {
          if (!state?.slidingWear || !isHinged(state) || state.closure !== 0)
            throw new Error("Prepare a reopened hinge bite to preview the leaf bundle.");
          const previewOptions = { food: true, maxClosureMm: message.target,
            torqueNm: message.torqueNm, stiffnessNPerMm3: message.stiffnessNPerMm3,
            feedCenter: message.feedCenter ?? reducedRun?.feedCenter, initialClosureMm: reducedRun?.initialClosureMm,
            material: normalizeReducedFoodMaterial(message.reducedFoodMaterial),
            foodLaw: normalizeReducedFoodLaw(message.reducedFoodLaw),
            bundleVariation: normalizeBundleVariation(message.bundleVariation), initialBiteIndex: slidingBites?.completedBites ?? 0 };
          const activeOptions = reducedRun ? JSON.parse(reducedConfig) : undefined;
          const activeVariation = normalizeBundleVariation(activeOptions?.bundleVariation);
          const matchesRun = activeOptions?.food && activeOptions.maxClosureMm === message.target &&
            activeOptions.torqueNm === message.torqueNm && activeOptions.stiffnessNPerMm3 === message.stiffnessNPerMm3 &&
            JSON.stringify(activeOptions.material) === JSON.stringify(previewOptions.material) &&
            activeVariation.enabled === previewOptions.bundleVariation.enabled && activeVariation.seed === previewOptions.bundleVariation.seed &&
            (!message.feedCenter || message.feedCenter.every((value,axis)=>value===reducedRun!.feedCenter[axis]));
          const preview = matchesRun ? reducedRun!.preview() :
            createReducedFoodPreview(state, previewOptions, await loadReducedFoodModule());
          const transfer: Transferable[] = [preview.leafOutlinePositions.buffer];
          for (const frame of preview.frames) {
            for (const values of [frame.sitePositions,frame.siteAxis,frame.siteThicknessMm,frame.siteCoverage,
              frame.sitePressureMPa,frame.siteDamage,frame.stripPositions,frame.stripLoadN,frame.stripDamage])
              transfer.push(values.buffer);
            if (frame.stripClear) transfer.push(frame.stripClear.buffer);
          }
          send({ type: "reduced-food-preview", requestId: message.requestId, preview }, transfer);
        } catch (error) {
          send({ type: "reduced-food-preview-error", requestId: message.requestId, message: error instanceof Error ? error.message : String(error) });
        }
        break;
      }
      case "wafer-preview": {
        try {
          if (!state?.slidingWear || !isHinged(state) || state.closure !== 0 || !message.stop.targetTorque)
            throw new Error("Prepare a repeated hinge bite with a torque limit to preview the wafer.");
          // Sliding updates replace interval entries and advance per-column cursors.
          // Give this bite its own cursors, interval lists, counters and solver workspace.
          const probe: HingeWearState = { ...state, warnings: [...state.warnings],
            columns: state.columns.map(c => ({ ...c, upper: c.upper.slice(), lower: c.lower.slice() })) };
          const upperTips = sources && crownRows && message.foodWafer.motion === "lower-carried"
            ? makeUpperTipFrames(sources[0], spaceCrownRows(crownRows, settings.crownPitch)[0], settings.crownRotations[0], settings.upperPose)
            : undefined;
          const result = advanceSlidingBite(probe, message.target, message.share, message.stop,
            { foodWafer: message.foodWafer, captureWaferPreview: true, waferUpperTips: upperTips });
          if (!result.waferPreview) throw new Error("The solver did not return wafer samples.");
          send({ type: "wafer-preview", requestId: message.requestId, preview: result.waferPreview });
        } catch (error) {
          send({ type: "wafer-preview-error", requestId: message.requestId, message: error instanceof Error ? error.message : String(error) });
        }
        break;
      }
      case "sliding-surface-view": {
        if (!state?.slidingWear) throw new Error("Prepare a sliding wear run to inspect its unloaded surfaces.");
        const { upper, lower, transfer } = await displaySurfaces(state, message.unloaded);
        unloadedView = message.unloaded;
        send({ type: "sliding-surface-view", unloaded: unloadedView, upper, lower }, transfer);
        break;
      }
      case "export": {
        if (!state) throw new Error("Prepare the wear grid first.");
        const mesh = await meshForOutput(state, message.row);
        const buffer = encodeWearPly(mesh, message.row === "upper" && !isHinged(state) ? -state.closure : 0,
          state.slidingWear ? "Toothwear Studio sliding wear: unloaded material at the current jaw pose" : undefined);
        send({ type: "exported", row: message.row, buffer }, [buffer]);
      }
    }
  } catch (error) {
    send({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
}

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
  advanceHingeWear, hingeSnapshot, hingeWorldGeometry, prepareHingeWear,
  type HingeClosureSettings, type HingeWearState,
} from "./hingeClosure";
import { rearLowerReference } from "./hingeReference";
import { nextGeometricWearRequest, type GeometricRunSettings } from "./runControl";

let sources: [WearGeometry, WearGeometry] | undefined;
let info: [SourceInfo, SourceInfo] | undefined;
let crownRows: [CrownRowLayout, CrownRowLayout] | undefined;
let state: WearState | undefined;
let traceSettings: VegetationSettings | undefined;
let traceRequestId = 0;
let settings = {
  spacing: 0.5, autoOpen: true, startingGap: null as number | null, contactSpread: 0, chipThickness: 0,
  upperPose: identityUpperSetupPose(), lowerPose: identityUpperSetupPose(),
  crownRotations: identityCrownRotations(), crownPitch: 0,
  mode: "geometric" as WearMode, hinge: undefined as HingeClosureSettings | undefined,
};
const checkCrownSpacing = createCrownSpacingChecker();
let cycle: BiteCycleMetrics | undefined;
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

async function frame(solveMs = 0, hingeSteps?: WearSnapshot[]) {
  if (!state) throw new Error("Prepare the wear grid first.");
  const solid = state;
  const meshStart = performance.now();
  const upper = await meshForOutput(solid, "upper");
  const lower = await meshForOutput(solid, "lower");
  const meshMs = performance.now() - meshStart, previewStart = performance.now();
  let trace: VegetationTrace | undefined;
  if (traceSettings && settings.mode === "geometric" && !isHinged(solid)) {
    try { trace = await compute.trace(solid, traceSettings); }
    catch (error) {
      send({ type: "trace-error", requestId: traceRequestId, message: error instanceof Error ? error.message : String(error) });
      traceSettings = undefined;
    }
  }
  const transfer = [upper.positions.buffer, upper.colors.buffer, upper.normals.buffer, lower.positions.buffer, lower.colors.buffer, lower.normals.buffer];
  if (trace) transfer.push(trace.pathPositions.buffer, trace.contactPositions.buffer);
  const hinge = isHinged(solid) ? {
    origin: solid.hinge.origin,
    rearPoint: solid.hinge.rearPoint,
    referenceRadius: solid.hinge.referenceRadius,
    angleDegrees: ((solid.closure - solid.initialOpening) / solid.hinge.referenceRadius) * 180 / Math.PI,
  } : undefined;
  send({
    type: "frame", upper, lower, grid: solid.grid, mode: settings.mode, cycle, hinge,
    snapshot: hingeSteps?.at(-1) ?? getWearSnapshot(solid),
    intermediateSnapshots: hingeSteps?.slice(0, -1),
    warnings: [...solid.warnings, ...(cycle?.warnings ?? [])],
    preparation: {
      autoOpen: settings.autoOpen, startingGap: settings.startingGap, upperPose: settings.upperPose,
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
let hingeRunGeneration = 0;
self.onmessage = (event: MessageEvent<WearRequest>) => {
  const message = event.data;
  // A pause only sets a stop flag. The active transaction owns the solid and
  // always returns its finished geometry, even if pause arrives during meshing.
  if (message.type === "pause-hinge") {
    hingeRunGeneration++;
    return;
  }
  const generation = hingeRunGeneration;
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
          upperPose: message.upperPose ?? identityUpperSetupPose(), lowerPose: message.lowerPose ?? identityUpperSetupPose(),
          crownRotations: message.crownRotations ?? identityCrownRotations(),
          crownPitch: message.crownPitch ?? (crownRows ? crownRowPitch(crownRows[0]) : 0),
        };
        if (nextSettings.hinge && nextSettings.mode !== "geometric") throw new Error("Hinged closure requires the geometric wear model.");
        if (nextSettings.hinge && nextSettings.chipThickness !== 0) throw new Error("Set thin-wall chipping to zero for hinged closure.");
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
          contactSpread: nextSettings.contactSpread, chipThickness: nextSettings.chipThickness,
          onProgress: (fraction: number, stage: string) => send({ type: "progress", fraction, message: stage }),
        };
        if (nextSettings.hinge) {
          const rearPoint = rearLowerReference(info[1], nextRows?.[1], nextSettings.lowerPose);
          state = prepareHingeWear(upper, lower, preparation, nextSettings.hinge, rearPoint);
          traceSettings = undefined;
        } else {
          state = prepareWear(upper, lower, preparation);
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
        if (settings.mode !== "geometric") throw new Error("Progressive closure is available in geometric mode.");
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
        while (generation === hingeRunGeneration && next?.type === "advance") {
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
      case "vegetation": {
        if (!state) throw new Error("Prepare the wear grid first.");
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
      case "export": {
        if (!state) throw new Error("Prepare the wear grid first.");
        const mesh = await meshForOutput(state, message.row);
        const buffer = encodeWearPly(mesh, message.row === "upper" && !isHinged(state) ? -state.closure : 0);
        send({ type: "exported", row: message.row, buffer }, [buffer]);
      }
    }
  } catch (error) {
    send({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
}

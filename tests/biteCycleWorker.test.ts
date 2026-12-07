import { expect, it, vi } from "vitest";
import { BoxGeometry } from "three";
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";
import { encodeWearPly } from "../src/wear/export";
import { createDefaultBiteCycleSettings } from "../src/wear/biteCycles";
import type { WearRequest, WearResponse } from "../src/wear/protocol";
import { DEFAULT_FOOD_WAFER } from "../src/wear/foodWafer";
import { DEFAULT_REDUCED_FOOD_MATERIAL } from "../src/wear/reducedFoodMaterial";
import { readFileSync } from "node:fs";
import { geometricRunComplete, nextGeometricWearRequest, type GeometricRunSettings } from "../src/wear/runControl";

async function loadBlockRowsInWorker(tiltDegrees = 0) {
  const file = (y:number) => {
    const geometry=new BoxGeometry(2,1,2).rotateZ(tiltDegrees * Math.PI / 180).translate(0,y,0);
    const result=encodeWearPly({positions:new Float32Array(geometry.getAttribute("position").array),indices:new Uint32Array(geometry.index!.array)});
    geometry.dispose();return result;
  };
  const files=[file(3),file(0)];
  let resolveResponse!:(message:WearResponse)=>void;
  const workerSelf={onmessage:undefined as undefined|((event:MessageEvent<WearRequest>)=>void),postMessage(message:WearResponse){
    if(message.type!=="progress"&&message.type!=="compute-status")resolveResponse(message);
  }};
  vi.stubGlobal("self",workerSelf);
  vi.stubGlobal("navigator",{});
  vi.stubGlobal("fetch",async(url:string|URL)=>({ok:true,headers:new Headers(),arrayBuffer:async()=>
    String(url).includes("reducedFood.wasm") ? new Uint8Array(readFileSync("src/wear/reducedFood.wasm")).buffer : files[Number(url)]}));
  const post = (message: WearRequest) => workerSelf.onmessage!({ data: message } as MessageEvent<WearRequest>);
  const dispatch=(message:WearRequest)=>{
    const result=new Promise<WearResponse>(resolve=>{resolveResponse=resolve;});
    post(message); return result;
  };
  vi.resetModules();
  await import("../src/wear/wear.worker");
  await dispatch({type:"load",sources:[{name:"upper.ply",url:"0"},{name:"lower.ply",url:"1"}]});
  return Object.assign(dispatch, { post });
}

it("resumes the selected leaf model, maps each mechanism, and clears its history before a matched dry bite",async()=>{
  try {
    const dispatch=await loadBlockRowsInWorker(12);
    await dispatch({type:"prepare",spacing:.25,autoOpen:true,startingGap:.1,slidingWear:true,hinge:{distance:20,offset:-2}});
    const run={type:"sliding-bites",target:2,share:.5,stopAfter:1,slidingForce:{targetTorque:60,contactStiffness:47.2},reducedFood:"bundle"} as const;
    const first=await dispatch(run);
    if(first.type!=="frame")throw Error(JSON.stringify(first));
    expect(first.snapshot.slidingBites).toMatchObject({completedBites:1,reducedFood:"bundle"});
    expect(first.snapshot.slidingBites!.mechanismVolumes!.food.lower).toBeGreaterThan(0);
    expect(first.contactMap!.lower.foodWear!.some(n=>n>0)).toBe(true);
    expect((await dispatch({...run,stopAfter:2}))).toMatchObject({snapshot:{slidingBites:{completedBites:2}}});
    expect((await dispatch({...run,reducedFood:"dry"})).type).toBe("error");
    expect(await dispatch({type:"reset"})).toMatchObject({type:"frame",snapshot:{removedUpperVolume:0}});
    const control=await dispatch({...run,reducedFood:"dry"});
    if(control.type!=="frame")throw Error(JSON.stringify(control));
    expect(control.snapshot.slidingBites).toMatchObject({reducedFood:"dry",completedBites:1,mechanismVolumes:{food:{upper:0,lower:0}}});
    expect(control.contactMap!.lower.directWear!.some(n=>n>0)).toBe(true);
    expect(control.contactMap!.lower.foodWear!.every(n=>n===0)).toBe(true);
  }finally{vi.unstubAllGlobals();}
});

it("stops automated food bites at a routing limit while keeping accepted wear inspectable and exportable", async () => {
  let steps = 0;
  // The mechanical route-failure cases are tested separately. Inject its stop
  // signal after a real bite to test worker batching and GUI request control.
  vi.doMock("../src/wear/reducedFood", async importOriginal => {
    const actual = await importOriginal<typeof import("../src/wear/reducedFood")>();
    return {...actual, createReducedFoodRun: (...args: Parameters<typeof actual.createReducedFoodRun>) => {
      const run = actual.createReducedFoodRun(...args);
      return {...run, step: () => {
        steps++;
        return {...run.step(), routingLimited: true, torqueLimited: false, stopReason: "routing-limit" as const};
      }};
    }};
  });
  try {
    const dispatch = await loadBlockRowsInWorker(12);
    await dispatch({type: "prepare", spacing: .25, autoOpen: true, startingGap: .1, slidingWear: true, hinge: {distance: 20, offset: -2}});
    const request = {type: "sliding-bites", target: 2, share: .5, stopAfter: 100,
      slidingForce: {targetTorque: 60, contactStiffness: 47.2}, reducedFood: "bundle"} as const;
    const stopped = await dispatch(request);
    if (stopped.type !== "frame") throw Error(JSON.stringify(stopped));
    expect(steps).toBe(1);
    expect(stopped.snapshot.slidingBites).toMatchObject({completedBites: 1, reducedFood: "bundle",
      foodRoutingLimited: true, contactLimited: false, stalled: false});
    expect(stopped.snapshot.removedLowerVolume).toBeGreaterThan(0);
    expect(stopped.contactMap!.lower.foodWear!.some(value => value > 0)).toBe(true);
    const settings: GeometricRunSettings = {jawMotion: "hinge", target: 2, step: .25, share: .5,
      pullTarget: 0, pullStep: 0, slidingBiteTarget: 100, slidingForce: request.slidingForce, reducedFood: "bundle"};
    expect(geometricRunComplete(stopped.snapshot, settings)).toBe(true);
    for (const continuous of [false, true])
      expect(nextGeometricWearRequest(stopped.snapshot, settings, continuous)).toBeNull();
    const duplicate = await dispatch({...request, stopAfter: 200});
    if (duplicate.type !== "frame") throw Error(JSON.stringify(duplicate));
    expect(steps).toBe(1);
    expect(duplicate.snapshot).toEqual(stopped.snapshot);
    expect(duplicate.lower.positions).toEqual(stopped.lower.positions);
    const exported = await dispatch({type: "export", row: "lower"});
    if (exported.type !== "exported") throw Error(JSON.stringify(exported));
    const mesh = new PLYLoader().parse(exported.buffer);
    expect(mesh.getAttribute("position").array).toEqual(stopped.lower.positions);
    mesh.dispose();
    const reset = await dispatch({type: "reset"});
    if (reset.type !== "frame") throw Error(JSON.stringify(reset));
    expect(reset.snapshot.slidingBites).toBeUndefined();
    expect(nextGeometricWearRequest(reset.snapshot, settings, true)).not.toBeNull();
  } finally {
    vi.doUnmock("../src/wear/reducedFood");
    vi.unstubAllGlobals();
  }
});

it("uses material settings for food previews and wear, and rejects material changes on an active run", async () => {
  try {
    const dispatch = await loadBlockRowsInWorker(12);
    await dispatch({type: "prepare", spacing: .25, autoOpen: true, startingGap: .1, slidingWear: true, hinge: {distance: 20, offset: -2}});
    const material = {...DEFAULT_REDUCED_FOOD_MATERIAL, leafThicknessMm: .48, abrasionCoefficientMm2PerN: 0};
    const previewRequest = {type: "reduced-food-preview", requestId: 1, target: 2, torqueNm: .06, stiffnessNPerMm3: 47.2} as const;
    const originalPreview = await dispatch(previewRequest);
    const customPreview = await dispatch({...previewRequest, reducedFoodMaterial: material});
    if (originalPreview.type !== "reduced-food-preview" || customPreview.type !== "reduced-food-preview")
      throw Error(JSON.stringify([originalPreview, customPreview]));
    expect(customPreview.preview.stopClosureMm).not.toBeCloseTo(originalPreview.preview.stopClosureMm, 6);
    const run = {type: "sliding-bites", target: 2, share: .5, stopAfter: 1,
      slidingForce: {targetTorque: 60, contactStiffness: 47.2}, reducedFood: "bundle", reducedFoodMaterial: material} as const;
    const result = await dispatch(run);
    if (result.type !== "frame") throw Error(JSON.stringify(result));
    expect(result.snapshot.slidingBites!.peakClosure).toBe(customPreview.preview.stopClosureMm);
    expect(result.snapshot.slidingBites!.mechanismVolumes!.food).toEqual({upper: 0, lower: 0});
    const nextPreview = await dispatch({...previewRequest, reducedFoodMaterial: material});
    const changedPreview = await dispatch({...previewRequest, reducedFoodMaterial: {...material, leafThicknessMm: .72}});
    if (nextPreview.type !== "reduced-food-preview" || changedPreview.type !== "reduced-food-preview")
      throw Error(JSON.stringify([nextPreview, changedPreview]));
    // The active run's cached preview must not override a changed material request.
    expect(changedPreview.preview.stopClosureMm).not.toBeCloseTo(nextPreview.preview.stopClosureMm, 6);
    expect(await dispatch({...run, stopAfter: 2, reducedFoodMaterial: {...material, friction: .4}}))
      .toMatchObject({type: "error", message: expect.stringMatching(/Reset the grid/)});
    expect(await dispatch({...previewRequest, reducedFoodMaterial: {...material, friction: -1}}))
      .toMatchObject({type: "reduced-food-preview-error"});
    expect(await dispatch({...run, stopAfter: 2, reducedFoodMaterial: {...material}}))
      .toMatchObject({type: "frame", snapshot: {slidingBites: {completedBites: 2}}});
  } finally {vi.unstubAllGlobals();}
});

it.each([undefined, { distance: 10, offset: -2 }])("runs sliding bites from the prepared opening and resumes from the last completed count (%j)", async hinge => {
  try {
    const dispatch = await loadBlockRowsInWorker(25);
    const prepare = { type: "prepare", spacing: .125, autoOpen: true, startingGap: .1, slidingWear: true, hinge } as const;
    const run = { type: "sliding-bites", target: .85, share: .5, stopAfter: 4 } as const;
    const prepared = await dispatch(prepare);
    if (prepared.type !== "frame") throw new Error(JSON.stringify(prepared));
    const queued = dispatch(run);
    dispatch.post({ type: "pause-hinge" });
    const paused = await queued;
    if (paused.type !== "frame") throw new Error(JSON.stringify(paused));
    expect(paused.snapshot).toEqual(prepared.snapshot);
    let last;
    for (let count = 1; count <= 4; count++) {
      const frame = await dispatch({ ...run, stopAfter: count });
      if (frame.type !== "frame") throw new Error(JSON.stringify(frame));
      expect(frame.snapshot.slidingBites?.completedBites).toBe(count);
      expect(frame.snapshot.slidingBites!.openingLowerVolume).toBeGreaterThan(0);
      expect(frame.snapshot.slidingBites!.closingLowerVolume).toBeGreaterThan(0);
      expect(frame.snapshot.closure).toBe(0);
      expect(frame.snapshot.slidingMaxDeflection).toBe(0);
      expect(frame.hinge?.angleDegrees).toBe(prepared.hinge?.angleDegrees);
      expect(frame.snapshot.removedLowerVolume).toBeGreaterThan(last?.removedLowerVolume ?? 0);
      last = frame.snapshot;
    }
    const duplicate = await dispatch(run);
    if (duplicate.type !== "frame") throw new Error(JSON.stringify(duplicate));
    expect(duplicate.snapshot).toEqual(last);
    expect((await dispatch({ type: "advance", target: .1, share: .5 })).type).toBe("error");
    const exported = await dispatch({ type: "export", row: "lower" });
    if (exported.type !== "exported") throw new Error(JSON.stringify(exported));
    const mesh = new PLYLoader().parse(exported.buffer);
    expect(mesh.getAttribute("position").array).toEqual(duplicate.lower.positions);
    mesh.dispose();
    const reset = await dispatch({ type: "reset" });
    if (reset.type !== "frame") throw new Error(JSON.stringify(reset));
    expect(reset.snapshot).toEqual(prepared.snapshot);
    let batched;
    const sampledBites: number[] = [];
    do {
      const frame = await dispatch(run);
      if (frame.type !== "frame") throw new Error(JSON.stringify(frame));
      expect(frame.snapshot.slidingBites!.completedBites).toBeGreaterThan(batched?.slidingBites?.completedBites ?? 0);
      for (const sample of [...frame.intermediateSnapshots ?? [], frame.snapshot]) {
        sampledBites.push(sample.slidingBites!.completedBites);
      }
      batched = frame.snapshot;
    } while (batched.slidingBites!.completedBites < 4);
    expect(batched).toEqual(last);
    expect(sampledBites).toEqual([1, 2, 3, 4]);
  } finally { vi.unstubAllGlobals(); }
});

it("ends identical sliding bites after no permanent wear and allows a different per-bite closure", async () => {
  try {
    const dispatch = await loadBlockRowsInWorker(25);
    await dispatch({ type: "prepare", spacing: .125, autoOpen: true, startingGap: .2, slidingWear: true });
    const run = { type: "sliding-bites", target: .1, share: .5, stopAfter: 100 } as const;
    const short = await dispatch(run);
    if (short.type !== "frame") throw new Error(JSON.stringify(short));
    expect(short.snapshot.slidingBites).toMatchObject({ completedBites: 1, stalled: true });
    expect(short.snapshot.removedLowerVolume).toBe(0);
    const duplicate = await dispatch(run);
    if (duplicate.type !== "frame") throw new Error(JSON.stringify(duplicate));
    expect(duplicate.snapshot).toEqual(short.snapshot);
    const deeper = await dispatch({ ...run, target: .7, stopAfter: 2 });
    if (deeper.type !== "frame") throw new Error(JSON.stringify(deeper));
    expect(deeper.snapshot.slidingBites).toMatchObject({ completedBites: 2, stalled: false, requestedClosure: .7 });
    expect(deeper.snapshot.removedLowerVolume).toBeGreaterThan(0);
  } finally { vi.unstubAllGlobals(); }
});

it("reports the whole-row reversal force and rechecks a stalled bite when its force settings change", async () => {
  try {
    const dispatch = await loadBlockRowsInWorker();
    await dispatch({ type: "prepare", spacing: .25, autoOpen: true, startingGap: .1, slidingWear: true });
    const run = { type: "sliding-bites", target: 18, share: .5, stopAfter: 10 } as const;
    const bite = async (targetForce: number, contactStiffness: number) => {
      const frame = await dispatch({ ...run, slidingForce: { targetForce, contactStiffness } });
      if (frame.type !== "frame" || !frame.snapshot.slidingBites) throw new Error(JSON.stringify(frame));
      expect(frame.snapshot.closure).toBe(0);
      expect(frame.contactMap?.bite).toBe(frame.snapshot.slidingBites.completedBites);
      // Uniform pressure on the flat 2 × 2 patch: F / 4; zero loaded slip.
      for (const row of [frame.contactMap!.upper, frame.contactMap!.lower]) {
        expect(row.pressure.length).toBe(64);
        expect(row.pressure[0]).toBeCloseTo(targetForce / 4, 4);
        expect(row.slip.every(value => value === 0)).toBe(true);
        expect(row.corners.length).toBe(12 * row.pressure.length);
      }
      return frame.snapshot.slidingBites;
    };
    // The flat 2 × 2 contact supports 400 N after 0.1 units of compression.
    const first = await bite(400, 1000);
    expect(first).toMatchObject({ completedBites: 1, limitReason: "force", stalled: true,
      slidingForce: { targetForce: 400, contactStiffness: 1000 } });
    expect(first.reversalForce).toBeCloseTo(400, 6);
    expect(first.peakClosure).toBeCloseTo(.2, 6);
    expect(await bite(400, 1000)).toEqual(first);
    const stiffer = await bite(400, 2000);
    expect(stiffer.completedBites).toBe(2);
    expect(stiffer.peakClosure).toBeCloseTo(.15, 6);
    const stronger = await bite(4800, 2000);
    expect(stronger.completedBites).toBe(3);
    expect(stronger.peakClosure).toBeCloseTo(.7, 6);
    expect(stronger.reversalForce).toBeCloseTo(4800, 6);
    const invalid = await dispatch({ ...run, stopAfter: 1, slidingForce: { targetForce: 0, contactStiffness: 1000 } });
    expect(invalid.type).toBe("error");
    const local = await dispatch(run);
    if (local.type !== "frame") throw new Error(JSON.stringify(local));
    expect(local.snapshot.slidingBites).toMatchObject({ completedBites: 4, limitReason: "deflection" });
    expect(local.snapshot.slidingBites?.slidingForce).toBeUndefined();
    expect(local.snapshot.slidingBites?.peakClosure).toBeCloseTo(.6, 6);
  } finally { vi.unstubAllGlobals(); }
});

it("returns force, one-sided torque and pressure maps for a hinged bite, and rejects a torque stop on a linear grid", async () => {
  try {
    const dispatch = await loadBlockRowsInWorker(12);
    const setup = { type: "prepare", spacing: .125, startingGap: .1, autoOpen: true, slidingWear: true } as const;
    const run = { type: "sliding-bites", target: 18, share: .5, stopAfter: 1,
      slidingForce: { targetTorque: 100, contactStiffness: 1000 } } as const;
    await dispatch(setup);
    expect(await dispatch(run)).toMatchObject({ type: "error" });
    await dispatch({ ...setup, hinge: { distance: 10, offset: -2 } });
    const frame = await dispatch(run);
    if (frame.type !== "frame") throw new Error(JSON.stringify(frame));
    const bite = frame.snapshot.slidingBites!;
    expect(bite).toMatchObject({ limitReason: "torque", completedBites: 1, slidingForce: run.slidingForce });
    expect(bite.reversalTorque).toBeCloseTo(100, 8);
    expect(bite.reversalForce).toBeGreaterThan(0);
    expect(bite.peakClosure).toBeLessThan(run.target);
    expect(frame.contactMap?.bite).toBe(1);
    expect(frame.contactMap!.lower.pressure.length).toBeGreaterThan(0);
    expect(frame.snapshot.closure).toBe(0);
  } finally { vi.unstubAllGlobals(); }
});

it("passes wafer settings through a hinged torque run and reports food abrasion independently", async () => {
  try {
    const dispatch = await loadBlockRowsInWorker(12);
    const setup = { type: "prepare", spacing: .125, startingGap: .1, autoOpen: true, slidingWear: true,
      hinge: { distance: 10, offset: -2 } } as const;
    await dispatch(setup);
    const foodWafer = { ...DEFAULT_FOOD_WAFER, abrasionCoefficient: 0 };
    const run = { type: "sliding-bites", target: 18, share: .5, stopAfter: 1, foodWafer } as const;
    expect(await dispatch(run)).toMatchObject({ type: "error" });
    const frame = await dispatch({ ...run, slidingForce: { targetTorque: 100, contactStiffness: 1000 } });
    if (frame.type !== "frame") throw Error(JSON.stringify(frame));
    expect(frame.snapshot.slidingBites).toMatchObject({ foodWafer, completedBites: 1, waferUpperVolume: 0, waferLowerVolume: 0 });
    expect(frame.snapshot.slidingBites!.waferReversalTorque).toBeGreaterThanOrEqual(0);
    expect(frame.snapshot.slidingBites!.waferReversalTorque!).toBeLessThanOrEqual(frame.snapshot.slidingBites!.reversalTorque!);
    expect(frame.snapshot.closure).toBe(0);
  } finally { vi.unstubAllGlobals(); }
});

it("previews the next carried wafer bite without changing either the fresh or worn crowns", async () => {
  try {
    const dispatch = await loadBlockRowsInWorker(12);
    await dispatch({ type: "prepare", spacing: .125, startingGap: .2, autoOpen: true, slidingWear: true,
      hinge: { distance: 10, offset: -2 } });
    const foodWafer = { ...DEFAULT_FOOD_WAFER, motion: "lower-carried" } as const;
    const stop = { targetTorque: 100, contactStiffness: 47.2 };
    const inputs = { target: 3, share: .5, foodWafer };
    for (let bite = 1; bite <= 2; bite++) {
      const before = await dispatch({ type: "sliding-surface-view", unloaded: true });
      const preview = await dispatch({ type: "wafer-preview", requestId: bite, stop, ...inputs });
      if (preview.type !== "wafer-preview") throw Error(JSON.stringify(preview));
      expect(preview.requestId).toBe(bite);
      expect(preview.preview.motion).toBe("lower-carried");
      expect(preview.preview.patches.length).toBeGreaterThan(0);
      expect(await dispatch({ type: "sliding-surface-view", unloaded: true })).toEqual(before);
      const run = await dispatch({ type: "sliding-bites", slidingForce: stop, stopAfter: bite, ...inputs });
      if (run.type !== "frame") throw Error(JSON.stringify(run));
      expect(run.snapshot.slidingBites?.completedBites).toBe(bite);
      expect(run.snapshot.slidingBites?.peakClosure).toBeCloseTo(preview.preview.peakClosure, 8);
      expect(run.snapshot.slidingBites).not.toHaveProperty("waferPreview");
    }
  } finally { vi.unstubAllGlobals(); }
});

it("can inspect and export unloaded material without turning head-on compression into permanent wear", async () => {
  try {
    const dispatch = await loadBlockRowsInWorker();
    const prepared = await dispatch({ type: "prepare", spacing: .25, autoOpen: true, slidingWear: true });
    if (prepared.type !== "frame") throw new Error(JSON.stringify(prepared));
    const loaded = await dispatch({ type: "advance", target: 2.15, share: .5 });
    if (loaded.type !== "frame") throw new Error(JSON.stringify(loaded));
    expect(loaded.snapshot.closure).toBeCloseTo(2.15);
    expect(loaded.snapshot.removedLowerVolume).toBeCloseTo(0, 10);
    expect(loaded.lower.positions).not.toEqual(prepared.lower.positions);

    const relaxed = await dispatch({ type: "sliding-surface-view", unloaded: true });
    if (relaxed.type !== "sliding-surface-view") throw new Error(JSON.stringify(relaxed));
    expect(relaxed.lower.positions).toEqual(prepared.lower.positions);
    const whileRelaxed = await dispatch({ type: "advance", target: 2.2, share: .5 });
    if (whileRelaxed.type !== "frame") throw new Error(JSON.stringify(whileRelaxed));
    expect(whileRelaxed.unloadedView).toBe(true);
    expect(whileRelaxed.lower.positions).toEqual(relaxed.lower.positions);
    const compressed = await dispatch({ type: "sliding-surface-view", unloaded: false });
    if (compressed.type !== "sliding-surface-view") throw new Error(JSON.stringify(compressed));
    expect(compressed.lower.positions).not.toEqual(relaxed.lower.positions);

    const exported = await dispatch({ type: "export", row: "lower" });
    if (exported.type !== "exported") throw new Error(JSON.stringify(exported));
    const mesh = new PLYLoader().parse(exported.buffer);
    expect(mesh.getAttribute("position").array).toEqual(relaxed.lower.positions);
    mesh.dispose();
  } finally { vi.unstubAllGlobals(); }
});

it("worker preserves common closure and cycle mode through repeat, reset and closed-pose export", async () => {
  try {
    const dispatch = await loadBlockRowsInWorker();
    const prepared=await dispatch({type:"prepare",spacing:.5,autoOpen:true,mode:"cycles"});
    if(prepared.type!=="frame")throw new Error("Expected prepared frame");
    expect(prepared.mode).toBe("cycles");
    expect(prepared.snapshot.closure).toBeCloseTo(2);
    expect(prepared.cycle?.completedCycles).toBe(0);
    const settings=createDefaultBiteCycleSettings({min:[-1,2.5,-1],max:[1,3.5,1]},.5);
    settings.openingAngle=0;settings.biteForce=1;
    const completed=await dispatch({type:"cycles",settings,count:2});
    if(completed.type!=="frame")throw new Error("Expected completed frame");
    expect(completed.cycle?.completedCycles).toBe(2);
    expect(completed.snapshot.closure).toBe(prepared.snapshot.closure);
    expect(completed.snapshot.removedUpperVolume).toBe(0);
    expect((await dispatch({type:"advance",target:3,share:.5})).type).toBe("error");
    const exported=await dispatch({type:"export",row:"upper"});
    if(exported.type!=="exported")throw new Error("Expected PLY");
    const mesh=new PLYLoader().parse(exported.buffer);
    mesh.computeBoundingBox();expect(mesh.boundingBox!.min.y).toBeCloseTo(.5);mesh.dispose();
    const reset=await dispatch({type:"reset"});
    if(reset.type!=="frame")throw new Error("Expected reset frame");
    expect(reset.mode).toBe("cycles");expect(reset.cycle?.completedCycles).toBe(0);
    expect(reset.upper.positions).toEqual(prepared.upper.positions);
    expect(reset.snapshot.closure).toBe(prepared.snapshot.closure);
    const geometric=await dispatch({type:"prepare",spacing:.5,autoOpen:true,mode:"geometric"});
    if(geometric.type!=="frame")throw new Error("Expected geometric frame");
    expect(geometric.snapshot.closure).toBe(0);expect(geometric.cycle).toBeUndefined();
    expect((await dispatch({type:"cycles",settings,count:1})).type).toBe("error");
    const gaussian=await dispatch({type:"prepare",spacing:.5,autoOpen:true,mode:"geometric",contactSpread:.25});
    if(gaussian.type!=="frame")throw new Error("Expected Gaussian grid");
    expect(gaussian.snapshot.contactSpread).toBe(.25);
    const worn=await dispatch({type:"advance",target:2.25,share:.5});
    if(worn.type!=="frame")throw new Error("Expected Gaussian wear");
    expect(worn.snapshot.removedUpperVolume).toBeGreaterThan(0);
    expect(worn.snapshot.removedUpperVolume).toBeCloseTo(worn.snapshot.removedLowerVolume,10);
    expect((await dispatch({type:"prepare",spacing:.5,autoOpen:true,contactSpread:3})).type).toBe("error");
    const gaussianReset=await dispatch({type:"reset"});
    if(gaussianReset.type!=="frame")throw new Error("Expected Gaussian reset");
    expect(gaussianReset.snapshot.contactSpread).toBe(.25);
    expect(gaussianReset.snapshot.closure).toBe(0);
    expect(gaussianReset.upper.positions).toEqual(gaussian.upper.positions);
  } finally {vi.unstubAllGlobals();}
});

it("prepares, advances, resets and exports both rows in their hinged world poses", async () => {
  try {
    const dispatch = await loadBlockRowsInWorker();
    const hinge = { distance: 10, offset: 2 };
    const prepared = await dispatch({ type: "prepare", spacing: .2, autoOpen: true, startingGap: .75, hinge });
    if (prepared.type !== "frame" || !prepared.hinge) throw new Error(JSON.stringify(prepared));
    const { origin, referenceRadius } = prepared.hinge;
    expect(origin).toEqual([-11, 2.5, 0]);
    expect(referenceRadius).toBeCloseTo(Math.hypot(10, 2));
    expect(prepared.snapshot.firstContactClosure).toBeCloseTo(.75);
    expect(prepared.preparation?.hinge).toEqual(hinge);
    expect(prepared.snapshot.removedLowerVolume).toBe(0);

    const travel = .375;
    const free = await dispatch({ type: "advance", target: travel, share: .5 });
    if (free.type !== "frame" || !free.hinge) throw new Error(JSON.stringify(free));
    expect(free.snapshot.removedUpperVolume + free.snapshot.removedLowerVolume).toBe(0);
    expect(free.upper.positions).toEqual(prepared.upper.positions);
    const radians = travel / referenceRadius;
    expect(free.hinge.angleDegrees - prepared.hinge.angleDegrees).toBeCloseTo(radians * 180 / Math.PI);
    const x = prepared.lower.positions[0] - origin[0], y = prepared.lower.positions[1] - origin[1];
    expect(free.lower.positions[0]).toBeCloseTo(origin[0] + Math.cos(radians) * x - Math.sin(radians) * y);
    expect(free.lower.positions[1]).toBeCloseTo(origin[1] + Math.sin(radians) * x + Math.cos(radians) * y);

    const worn = await dispatch({ type: "advance", target: 1.25, share: .5 });
    if (worn.type !== "frame") throw new Error(JSON.stringify(worn));
    expect(worn.snapshot.removedLowerVolume).toBeGreaterThan(0);
    expect(worn.snapshot.removedUpperVolume).toBeCloseTo(worn.snapshot.removedLowerVolume, 8);
    for (const row of ["upper", "lower"] as const) {
      const result = await dispatch({ type: "export", row });
      if (result.type !== "exported") throw new Error("Expected a PLY export");
      const mesh = new PLYLoader().parse(result.buffer);
      expect(mesh.getAttribute("position").array).toEqual(worn[row].positions);
      mesh.dispose();
    }
    const failed = await dispatch({ type: "prepare", spacing: .2, autoOpen: true, hinge: { distance: 0, offset: 0 } });
    expect(failed.type).toBe("error");
    const reset = await dispatch({ type: "reset" });
    if (reset.type !== "frame") throw new Error("Expected a reset frame");
    expect(reset.hinge).toEqual(prepared.hinge);
    expect(reset.lower.positions).toEqual(prepared.lower.positions);
    expect(reset.snapshot.removedLowerVolume).toBe(0);
    const translated = await dispatch({ type: "prepare", spacing: .2, autoOpen: true });
    if (translated.type !== "frame") throw new Error("Expected a linear frame");
    expect(translated.hinge).toBeUndefined();
    expect(translated.snapshot.firstContactClosure).toBeCloseTo(2);
  } finally { vi.unstubAllGlobals(); }
});

it("prepares sliding wear as an opt-in rule and preserves it through reset", async () => {
  try {
    const dispatch = await loadBlockRowsInWorker();
    const setup = { type: "prepare", spacing: .25, autoOpen: true, startingGap: .1, slidingWear: true } as const;
    const prepared = await dispatch(setup);
    if (prepared.type !== "frame") throw new Error(JSON.stringify(prepared));
    expect(prepared.snapshot.slidingWear).toBe(true);
    expect(prepared.snapshot.slidingMaxDeflection).toBe(0);
    const vegetation = { direction: "+x", centerY: 1, thickness: 1, abrasionRate: .1, pullPerClosure: 1 } as const;
    for (const incompatible of [
      { ...setup, mode: "cycles" }, { ...setup, contactSpread: .25 }, { ...setup, chipThickness: .25 },
      { type: "vegetation", distance: 1, settings: vegetation }, { type: "advance", target: .3, share: .5, vegetation },
    ] satisfies WearRequest[]) {
      expect((await dispatch(incompatible)).type).toBe("error");
    }
    const reset = await dispatch({ type: "reset" });
    if (reset.type !== "frame") throw new Error(JSON.stringify(reset));
    expect(reset.snapshot).toEqual(prepared.snapshot);
    const geometric = await dispatch({ type: "prepare", spacing: .25, autoOpen: true, startingGap: .1 });
    if (geometric.type !== "frame") throw new Error(JSON.stringify(geometric));
    expect(geometric.snapshot.slidingWear ?? false).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

it.each([0, 0.24])("keeps every hinged increment and the same worn meshes across Run, Step and export with spread %s", async contactSpread => {
  try {
    const dispatch = await loadBlockRowsInWorker();
    const setup = { type: "prepare", spacing: .2, autoOpen: true, startingGap: .1, hinge: { distance: 10, offset: 2 }, contactSpread } as const;
    const request = { type: "hinge-run", target: .8, step: .125, share: .5 } as const;
    const prepared = await dispatch(setup);
    if (prepared.type !== "frame") throw new Error(JSON.stringify(prepared));
    expect(prepared.snapshot.contactSpread).toBe(contactSpread);
    const samples = [];
    let frames = 0;
    let lastFrame: Extract<WearResponse, { type: "frame" }>;
    do {
      const frame = await dispatch(request);
      if (frame.type !== "frame") throw new Error(JSON.stringify(frame));
      samples.push(...(frame.intermediateSnapshots ?? []), frame.snapshot);
      lastFrame = frame;
      frames++;
    } while (lastFrame.snapshot.closure < request.target);
    expect(samples.map(s => s.closure)).toEqual([.125, .25, .375, .5, .625, .75, .8]);
    expect(frames).toBeLessThan(samples.length);
    expect(lastFrame.snapshot.removedUpperVolume).toBeGreaterThan(0);
    for (const row of ["upper", "lower"] as const) {
      const exported = await dispatch({ type: "export", row });
      if (exported.type !== "exported") throw new Error("Expected the worn PLY");
      const mesh = new PLYLoader().parse(exported.buffer);
      expect(mesh.getAttribute("position").array).toEqual(lastFrame[row].positions);
      mesh.dispose();
    }
    const reset = await dispatch({ type: "reset" });
    if (reset.type !== "frame") throw new Error(JSON.stringify(reset));
    expect(reset.snapshot).toEqual(prepared.snapshot);
    for (const snapshot of samples) {
      const manual = await dispatch({ type: "advance", target: snapshot.closure, share: .5 });
      if (manual.type !== "frame") throw new Error(JSON.stringify(manual));
      expect(manual.snapshot).toEqual(snapshot);
      if (snapshot.closure === request.target) {
        expect(manual.upper).toEqual(lastFrame.upper);
        expect(manual.lower).toEqual(lastFrame.lower);
      }
    }
    const exhausted = await dispatch({ ...request, target: 1000, step: 5 });
    if (exhausted.type !== "frame") throw new Error(JSON.stringify(exhausted));
    expect(exhausted.snapshot.materialExhausted).toBe(true);
    expect(exhausted.snapshot.closure).toBeLessThan(1000);
    expect(exhausted.intermediateSnapshots?.some(s => s.materialExhausted)).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

it("pauses queued and active hinge batches at an increment boundary and can resume", async () => {
  try {
    const dispatch = await loadBlockRowsInWorker();
    const prepared = await dispatch({ type: "prepare", spacing: .2, autoOpen: true, startingGap: .1,
      hinge: { distance: 10, offset: 2 } });
    if (prepared.type !== "frame") throw new Error(JSON.stringify(prepared));
    const request = { type: "hinge-run", target: 1, step: .125, share: .5 } as const;
    const queued = dispatch(request);
    dispatch.post({ type: "pause-hinge" });
    const cancelled = await queued;
    if (cancelled.type !== "frame") throw new Error(JSON.stringify(cancelled));
    expect(cancelled.snapshot).toEqual(prepared.snapshot);
    const running = dispatch(request);
    setTimeout(() => dispatch.post({ type: "pause-hinge" }), 0);
    const paused = await running;
    if (paused.type !== "frame") throw new Error(JSON.stringify(paused));
    expect(paused.snapshot.closure).toBe(request.step);
    const exported = await dispatch({ type: "export", row: "lower" });
    if (exported.type !== "exported") throw new Error(JSON.stringify(exported));
    const mesh = new PLYLoader().parse(exported.buffer);
    expect(mesh.getAttribute("position").array).toEqual(paused.lower.positions);
    mesh.dispose();
    const resumed = await dispatch({ ...request, target: .25 });
    if (resumed.type !== "frame") throw new Error(JSON.stringify(resumed));
    expect(resumed.snapshot.closure).toBe(.25);
  } finally { vi.unstubAllGlobals(); }
});

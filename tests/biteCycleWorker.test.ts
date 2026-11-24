import { expect, it, vi } from "vitest";
import { BoxGeometry } from "three";
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";
import { encodeWearPly } from "../src/wear/export";
import { createDefaultBiteCycleSettings } from "../src/wear/biteCycles";
import type { WearRequest, WearResponse } from "../src/wear/protocol";

async function loadBlockRowsInWorker() {
  const file = (y:number) => {
    const geometry=new BoxGeometry(2,1,2).translate(0,y,0);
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
  vi.stubGlobal("fetch",async(url:string)=>({ok:true,headers:new Headers(),arrayBuffer:async()=>files[Number(url)]}));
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

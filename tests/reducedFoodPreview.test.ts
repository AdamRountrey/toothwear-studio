import {expect,it} from "vitest";
import {createReducedPreviewCapture} from "../src/wear/reducedFoodPreview";
import type {ReducedCaptureState,ReducedGeometry,ReducedNode,ReducedTracePoint} from "../src/wear/reducedFoodKernel.mjs";

const point:ReducedTracePoint={phase:"closing",closureMm:0,torqueNm:0,upperFoodN:0,lowerFoodN:0,directN:0,
  upperDoseNmm:0,lowerDoseNmm:0,escapedMm3:0,brokenStrips:0,upperProjectedN:0,lowerProjectedN:0,
  directTorqueNm:0,stripTorqueNm:0,localTorqueNm:0,frictionTorqueNm:0};

function fixture(nb=3,m=1,routePoints=3){
  const nodes:ReducedNode[]=Array.from({length:2},(_,cell)=>({cell,lo:4+cell*7,hi:10+cell*10,x:200,z:cell*3,
    r:200,metric:1,referenceArc:0,cosPlane:1,total:1,mask:1,upperCos:1,lowerCos:1}));
  const geometry:ReducedGeometry={grid:{nx:2,nz:1},spacing:3,
    sites:nodes.map(node=>({node,projectedAreaMm2:1,exitDistanceMm:3})),patchColumns:[],
    feed:{leaves:[{thickness:1}]},setup:{stiffnessNPerMm3:10,torqueNm:160},referenceRadius:200,
    initialClosureMm:0,checkThroughMm:1,material:{compressionModulusMPa:4,crushYieldMPa:.35,crushHardeningMPa:.6,
      maxPlasticStrain:.72,minimumThicknessFraction:.12,membraneModulusMPa:28,tearStrengthMPa:2,tearEnergyNPerMm:.35}};
  const state:ReducedCaptureState & {bridgeRoutes?:Float64Array;bridgeRouteOffsets?:number[]}={
    sites:new Float64Array(nodes.flatMap(n=>[n.hi-n.lo,1,1,1,200,1,1,0,0,1,1,.5,1,1,3,-1])),
    history:new Float64Array([0,1,0,0,0,0,0,0,0,1,0,0,0,0,0,0]),strips:new Float64Array(14*m),
    stripHistory:new Float64Array(7*m),directWear:new Float64Array(),damage:new Float64Array(2),cells:[0,1],n:2,m,
    bridges:new Float64Array(11*nb),bridgeHistory:new Float64Array(12*nb),nb,
    bridgeRoutes:new Float64Array(3*routePoints*nb),bridgeRouteOffsets:Array.from({length:nb+1},(_,i)=>i*routePoints*3),
  };
  for(let i=0;i<m;i++){
    state.strips.set([0,1,-2,0,3,1,1,1,0,0,1,.5,200,1],14*i);
    state.stripHistory[7*i]=-1; // Blocked local support must not be drawn.
  }
  for(let i=0;i<nb;i++){
    state.bridges![11*i+1]=1;
    for(let j=0;j<routePoints;j++)state.bridgeRoutes!.set([200+i+j,j%2?10:0,6+j],3*(i*routePoints+j));
  }
  return {geometry,state,capture:createReducedPreviewCapture(geometry,[100,50,-999],0,[200,0,0],[])};
}

it("draws every accepted route bend in world coordinates and hides blocked routes",()=>{
  const {state,capture}=fixture();
  state.bridgeHistory!.set([1,.5,.2,.2,3,0,0,0,999,999,999,999],0);
  state.bridgeHistory![12+3]=1;state.bridgeHistory![12+4]=100;state.bridgeHistory![12+5]=1;
  state.bridgeHistory![24+3]=1;
  capture.capture.onFrame(point,state);
  const preview=capture.finish(0,false),frame=preview.frames[0];
  expect(preview).toMatchObject({totalBridges:3,sampledBridges:2,sampledStrips:5});
  expect(frame.bridgeStats).toEqual({potential:3,clear:2,loaded:1,torn:2,pulled:1,maxPullThroughMm:.5,displayed:2});
  expect([...frame.stripClear!]).toEqual([0,1,1,1,1]);
  // Preserve the intermediate point; never replace it with the endpoint chord.
  expect([...frame.stripPositions.slice(6,18)]).toEqual([300,50,6,301,60,7,301,60,7,302,50,8]);
  expect([...frame.stripLoadN]).toEqual([0,3,3,0,0]);
  expect(frame.stripDamage[3]).toBe(1);
});

it("reserves display capacity for loaded complete routes while bounding total segments",()=>{
  const {state,capture}=fixture(100,1000,81);
  state.bridgeHistory![99*12+4]=3;
  capture.capture.onFrame(point,state);
  const preview=capture.finish(0,false),frame=preview.frames[0];
  expect(preview.sampledStrips).toBe(4000);
  expect(preview.sampledBridges).toBe(45);
  expect(frame.stripLoadN.length).toBe(4000);
  // A loaded route at the far end of the candidate list is included first.
  expect([...frame.stripLoadN.slice(400,480)].every(value=>value===3)).toBe(true);
  expect((frame.stripPositions.length/6-400)%80).toBe(0);
  expect(frame.bridgeStats).toMatchObject({potential:100,clear:100,loaded:1,displayed:45});
});

it("does not invent an endpoint chord when the captured route is missing or exceeds the display budget",()=>{
  const missing=fixture(1,0);
  missing.state.bridgeRoutes=undefined;missing.state.bridgeRouteOffsets=undefined;
  missing.state.bridgeHistory![4]=5;
  missing.capture.capture.onFrame(point,missing.state);
  expect(missing.capture.finish(0,false).frames[0].stripPositions.length).toBe(0);
  const long=fixture(1,0,4002);
  long.capture.capture.onFrame(point,long.state);
  expect(long.capture.finish(0,false).sampledStrips).toBe(0);
});

it("uses solved food motion under load and keeps unloaded food inside its feed-plane clearance",()=>{
  const {state,geometry,capture}=fixture(0,0);
  for(const {node} of geometry.sites){node.lo=-5;node.hi=5;}
  state.sites[0]=state.sites[16]=10;
  // A force-free coordinate is not a unique physical position. The preview
  // must not pull separated food onto the upper tooth because of that choice.
  state.localState=new Float64Array([0,-9,0,0,0,-9,0,0]);
  state.localContactStride=22;state.localContact=new Float64Array(44);
  capture.capture.onFrame(point,state);
  expect(capture.finish(0,false).frames[0].sitePositions[1]).toBe(50);
  // Under contact, the shared coordinate is meaningful and must be drawn.
  state.localState[0]=.2;state.localState[1]=.1;
  state.localContact[6]=1;state.localContact[7]=2;
  capture.capture.onFrame({...point,closureMm:9.3},state);
  const loaded=capture.finish(0,false).frames[1];
  expect(loaded.sitePositions[1]).toBeCloseTo(50+200*Math.sin(4.7/200),5);
  expect(loaded.sitePressureMPa[0]).toBeCloseTo(1.5,6);
});

it("follows transported material into an initially empty receiver without losing its thickness",()=>{
  const {state,geometry}=fixture(0,0);
  const receiver={...geometry.sites[0].node,cell:2,z:9,lo:-5,hi:5,total:0,mask:0};
  geometry.transportNodes=[...geometry.sites.map(site=>site.node),receiver];
  const capture=createReducedPreviewCapture(geometry,[100,50,0],0,[200,0,0],[]);
  state.cells[0]=2;state.sites[0]=10;
  capture.capture.onFrame(point,state);
  const frame=capture.finish(0,false).frames[0];
  expect(frame.sitePositions[2]).toBe(9);
  expect(frame.siteThicknessMm[0]).toBe(1);
  expect(frame.siteCoverage[0]).toBe(1);
});

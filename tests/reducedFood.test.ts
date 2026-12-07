import {readFileSync} from "node:fs";
import {it,expect} from "vitest";
import {prepareWearColumns,type Interval} from "../src/wear/engine";
import type {HingeWearState} from "../src/wear/hingeClosure";
import {createReducedFoodRun,createReducedFoodPreview} from "../src/wear/reducedFood";
import {createReducedPreviewCapture} from "../src/wear/reducedFoodPreview";
import {prepareReducedModel,runReducedBite,type ReducedCaptureState,type ReducedGeometry,type ReducedNode,type ReducedTracePoint} from "../src/wear/reducedFoodKernel.mjs";
import {bundleBounds,createBundleBlades,normalizeBundleVariation} from "../src/wear/reducedBundle";
import {DEFAULT_REDUCED_FOOD_MATERIAL,normalizeReducedFoodMaterial} from "../src/wear/reducedFoodMaterial";

const module=new WebAssembly.Module(new Uint8Array(readFileSync("src/wear/reducedFood.wasm")));
function fixture(gap:number,upperHeight:number):HingeWearState {
  const grid={originX:200,originZ:0,nx:5,nz:3,spacing:1};
  const heights=Array.from({length:grid.nx*grid.nz},(_,i)=>.7*(i%grid.nx));
  const cap=(a:number,b:number):Interval=>({min:a,max:b,initialMin:a,initialMax:b,initialMinSlope:[.7,0],initialMaxSlope:[.7,0]});
  const state=prepareWearColumns(grid,{columns:heights.map(h=>[cap(h+gap,h+gap+upperHeight),cap(h+gap+16,h+gap+20)]),openColumns:0},
    {columns:heights.map(h=>[cap(h-10,h)]),openColumns:0},{spacing:1,slidingWear:true},200);
  return {...state,hinge:{distance:200,offset:0,referenceRadius:200,origin:[0,0,0],rearPoint:[200,0,0]}};
}
const settings={stepMm:.1,torqueNm:10,stiffnessNPerMm3:47.2,maxClosureMm:10,feedCenter:[203,0,1] as [number,number,number]};
it("keeps omitted and explicit historical materials identical over repeated bites and previews",()=>{
  const initial=fixture(5,10),options={...settings,food:true,bundleVariation:{enabled:true,seed:17}};
  const omitted=createReducedFoodRun(initial,options,module);
  const explicit=createReducedFoodRun(initial,{...options,material:{...DEFAULT_REDUCED_FOOD_MATERIAL}},module);
  for(let bite=0;bite<3;bite++){
    expect(explicit.preview()).toEqual(omitted.preview());
    expect(explicit.step()).toEqual(omitted.step());
  }
});

it("applies custom abrasiveness to both rows without changing first-bite loading or direct wear",()=>{
  const initial=fixture(5,10),options={...settings,food:true};
  const run=(coefficient:number)=>createReducedFoodRun(initial,{...options,
    material:normalizeReducedFoodMaterial({abrasionCoefficientMm2PerN:coefficient})},module).step();
  const baseline=run(.0005),double=run(.001),nonabrasive=run(0);
  for(const result of [double,nonabrasive]){
    expect(result.stopClosureMm).toBe(baseline.stopClosureMm);
    expect(result.upperFoodN).toBe(baseline.upperFoodN);
    expect(result.lowerFoodN).toBe(baseline.lowerFoodN);
    expect(result.volumes.direct).toEqual(baseline.volumes.direct);
  }
  for(const row of ["upper","lower"] as const){
    expect(baseline.volumes.food[row]).toBeGreaterThan(0);
    expect(double.volumes.food[row]).toBeCloseTo(2*baseline.volumes.food[row],10);
    expect(nonabrasive.volumes.food[row]).toBe(0);
  }
  // Earlier experiment scripts retain their explicit coefficient override.
  const legacy=createReducedFoodRun(initial,{...options,material:normalizeReducedFoodMaterial(),coefficientMm2PerN:0},module).step();
  expect(legacy).toEqual(nonabrasive);
});

it.each([{compressionModulusMPa:.4},{leafThicknessMm:.5},{friction:0}])
  ("uses custom food mechanics in both preview and wear while isolating concurrent runs: %j",change=>{
    const initial=fixture(5,10),options={...settings,food:true};
    const baseline=createReducedFoodRun(initial,options,module).step();
    const material=normalizeReducedFoodMaterial(change),stable={...material};
    const session=createReducedFoodRun(initial,{...options,material},module);
    // Editing a caller's controls must not silently alter a prepared run.
    material.leafThicknessMm=4;material.friction=2;
    const preview=session.preview(),result=session.step();
    expect(result.stopClosureMm).not.toBe(baseline.stopClosureMm);
    expect(result).toEqual(createReducedFoodRun(initial,{...options,material:stable},module).step());
    const reversal=preview.frames.find(frame=>frame.closureMm===preview.stopClosureMm)!;
    expect(preview.stopClosureMm).toBe(result.stopClosureMm);
    expect(reversal.torqueNm).toBe(result.torqueNm);
    expect(reversal.upperFoodN).toBe(result.upperFoodN);
    expect(reversal.lowerFoodN).toBe(result.lowerFoodN);
    expect(createReducedFoodRun(initial,options,module).step()).toEqual(baseline);
  });

it("reuses exact footprint distances across retries while matching eagerly measured food loading and wear",()=>{
  const queries=[0,0,0],distance=(x:number)=>2+(x-200)/10;
  const geometry:ReducedGeometry={grid:{nx:3,nz:1},spacing:1,
    sites:[.5,100,8].map((gap,cell)=>({exitDistanceMm:-1,projectedAreaMm2:1,
      node:{cell,x:200+cell,z:0,r:200+cell,metric:(200+cell)/200,referenceArc:0,
        cosPlane:1,total:1,mask:1,lo:0,hi:gap,upperCos:.8,lowerCos:.6}})),
    exitDistanceAt:x=>{queries[Math.round(x-200)]++;return distance(x);},patchColumns:[],
    feed:{leaves:[{thickness:1}]},setup:{stiffnessNPerMm3:47.2,torqueNm:160},referenceRadius:200,
    initialClosureMm:-1,checkThroughMm:1,material:{compressionModulusMPa:4,crushYieldMPa:.35,crushHardeningMPa:.6,
      maxPlasticStrain:.72,minimumThicknessFraction:.12,membraneModulusMPa:28,tearStrengthMPa:2,tearEnergyNPerMm:.35}};
  const eager:ReducedGeometry={...geometry,exitDistanceAt:undefined,
    sites:geometry.sites.map(site=>({...site,exitDistanceMm:distance(site.node.x)}))};
  const simulate=(g:ReducedGeometry)=>runReducedBite(prepareReducedModel(g,{connectivity:"neighbor",transportMode:"legacy"},module),{stepMm:.1});
  const first=simulate(geometry);
  expect(queries).toEqual([1,0,0]);
  expect(first).toEqual(simulate(eager));
  expect(simulate(geometry)).toEqual(first);
  expect(queries).toEqual([1,0,0]);
  // A wider search includes the second support and its intervening route.
  // Previously unused sites must receive their exact distance at this point.
  geometry.checkThroughMm=eager.checkThroughMm=9;
  expect(simulate(geometry)).toEqual(simulate(eager));
  expect(queries).toEqual([1,1,1]);
});
it("varies the three overlapping leaves reproducibly while keeping each leaf's size",()=>{
  const variation={enabled:true,seed:123},a=createBundleBlades(variation,0),b=createBundleBlades(variation,1);
  expect(a).toEqual(createBundleBlades(variation,0));
  expect(a).not.toEqual(b);
  expect(a).not.toEqual(createBundleBlades({...variation,seed:124},0));
  expect(a.map(v=>[v.length,v.width])).toEqual(b.map(v=>[v.length,v.width]));
  expect(createBundleBlades(undefined,0)).toEqual(createBundleBlades({enabled:false,seed:999},20));
  const bounds=bundleBounds(variation);
  for(let bite=0;bite<20;bite++)for(const leaf of createBundleBlades(variation,bite))for(let j=0;j<32;j++){
    const x=leaf.length/2*Math.cos(j*Math.PI/16),z=leaf.width/2*Math.sin(j*Math.PI/16);
    const xx=leaf.dx+x*leaf.cos-z*leaf.sin,zz=leaf.dz+x*leaf.sin+z*leaf.cos;
    expect(xx>=bounds[0]&&xx<=bounds[1]&&zz>=bounds[2]&&zz<=bounds[3]).toBe(true);
  }
  expect(()=>normalizeBundleVariation({enabled:true,seed:NaN})).toThrow(/seed/);
  expect(()=>normalizeBundleVariation({enabled:true,seed:-1})).toThrow(/seed/);
  expect(()=>normalizeBundleVariation({enabled:true,seed:1.5})).toThrow(/seed/);
});

it("previews the exact next seeded bundle without consuming it or changing subsequent wear",()=>{
  const state=fixture(5,10),options={...settings,food:true,bundleVariation:{enabled:true,seed:17}};
  const run=createReducedFoodRun(state,options,module),control=createReducedFoodRun(state,options,module);
  const firstPreview=run.preview();
  expect(run.preview()).toEqual(firstPreview);
  expect(firstPreview.bundleBiteNumber).toBe(1);
  const first=run.step();
  expect(first).toEqual(control.step());
  const nextPreview=run.preview();
  expect(nextPreview.bundleBiteNumber).toBe(2);
  expect(nextPreview.leafOutlinePositions).not.toEqual(firstPreview.leafOutlinePositions);
  expect(nextPreview).toEqual(createReducedFoodPreview(first.state,{...options,initialBiteIndex:1},module));
  const next=run.step();
  expect(next).toEqual(control.step());
  expect(nextPreview.stopClosureMm).toBe(next.stopClosureMm);
  const reversal=nextPreview.frames.find(frame=>frame.closureMm===nextPreview.stopClosureMm)!;
  expect(reversal.torqueNm).toBe(next.torqueNm);
  expect(reversal.upperFoodN).toBe(next.upperFoodN);
  expect(reversal.lowerFoodN).toBe(next.lowerFoodN);
});
it("abrades a loaded proud food-contact cap without inventing slip on a flat opposing face",()=>{
  const state=fixture(.1,10),center=7;
  for(let cell=0;cell<state.columns.length;cell++){
    const c=state.columns[cell];
    c.upper=[{min:.1,max:10,initialMin:.1,initialMax:10,initialMinSlope:[0,0]}];c.upperStart=0;
    c.lower=[{min:-10,max:cell===center?0:-1,initialMin:-10,initialMax:0,initialMaxSlope:[0,0]}];c.lowerEnd=0;
  }
  const result=createReducedFoodRun(state,{...settings,food:true,maxClosureMm:2},module).step();
  expect(result.ledger.food.lower[center]).toBeGreaterThan(0);
  expect(result.state.columns[center].lower[0].max).toBeLessThan(0);
  expect(result.ledger.food.upper[center]).toBe(0);
  expect(result.ledger.direct.lower[center]).toBe(0);
  const noAbrasive=createReducedFoodRun(state,{...settings,food:true,maxClosureMm:2,coefficientMm2PerN:0},module).step();
  expect(noAbrasive.state.columns[center].lower[0].max).toBe(0);
});
it("extends the closing search past the initial horizon and reuses the same unworn input for wet and dry sessions",()=>{
  const state=fixture(5,10);
  const dry=createReducedFoodRun(state,{...settings,food:false},module).step();
  const wet=createReducedFoodRun(state,{...settings,food:true},module).step();
  expect(dry.stopClosureMm).toBeGreaterThan(5);
  expect(wet.stopClosureMm).toBeLessThan(dry.stopClosureMm);
  for(const r of [dry,wet]){
    expect(r.torqueNm).toBeCloseTo(10,3);
    expect(r.state.closure).toBe(0);
    for(const side of ["upper","lower"] as const){
      const total=r.ledger.food[side].reduce((a,b)=>a+b)+r.ledger.direct[side].reduce((a,b)=>a+b);
      expect(total).toBeCloseTo(r.state[side==="upper"?"removedUpperVolume":"removedLowerVolume"],11);
    }
  }
  expect(dry.volumes.food.upper).toBe(0);
  expect(wet.volumes.food.upper).toBeGreaterThan(0);
  expect(state.removedUpperVolume).toBe(0);
});
it("preserves cumulative direct removal while clearing surface attribution when the underlying layer is exposed",()=>{
  const session=createReducedFoodRun(fixture(.1,.01),{...settings,food:false,torqueNm:1000,maxClosureMm:1.5},module);
  const a=session.step();
  expect(a.state.columns[0].upperStart).toBe(1);
  expect(a.ledger.direct.upper[0]).toBeGreaterThan(0);
  expect(a.surfaceLedger.direct.upper[0]).toBe(0);
  expect(a.surfaceLedger.direct.lower[0]).toBeGreaterThan(0);
  const b=session.step();
  expect(b.volumes.direct.upper).toBe(a.volumes.direct.upper);
  expect(b.ledger.direct.upper[0]).toBe(a.ledger.direct.upper[0]);
});

it("captures a bounded accepted bite replay without changing worn geometry or subsequent wear",()=>{
  const options={...settings,food:true};
  const initial=fixture(5,10);
  const run=createReducedFoodRun(initial,options,module);
  const first=run.step();
  const untouched=JSON.stringify(first.state);
  const preview=run.preview();
  const independent=createReducedFoodPreview(first.state,{...options,initialClosureMm:run.initialClosureMm},module);
  expect(preview.frames).toEqual(independent.frames);
  expect(JSON.stringify(first.state)).toBe(untouched);
  expect(preview.frames.length).toBeGreaterThan(3);
  expect(preview.frames.length).toBeLessThanOrEqual(48);
  expect(preview.frames[0].phase).toBe("closing");
  expect(preview.frames.at(-1)!.phase).toBe("opening");
  expect(preview.frames.at(-1)!.closureMm).toBe(preview.initialClosureMm);
  expect(preview.frames.some(frame=>frame.closureMm===preview.stopClosureMm)).toBe(true);
  for(const frame of preview.frames){
    for(const array of [frame.sitePositions,frame.siteAxis,frame.siteThicknessMm,frame.siteCoverage,
      frame.sitePressureMPa,frame.siteDamage,frame.stripPositions,frame.stripLoadN,frame.stripDamage])
      expect([...array].every(Number.isFinite)).toBe(true);
    expect([...frame.siteCoverage,...frame.siteDamage,...frame.stripDamage].every(value=>value>=0&&value<=1)).toBe(true);
  }
  const next=run.step();
  const control=createReducedFoodRun(initial,options,module);
  control.step();
  expect(next).toEqual(control.step());
  const reversal=preview.frames.find(frame=>frame.closureMm===preview.stopClosureMm)!;
  expect(preview.stopClosureMm).toBe(next.stopClosureMm);
  expect(reversal.torqueNm).toBe(next.torqueNm);
  expect(reversal.upperFoodN).toBe(next.upperFoodN);
  expect(reversal.lowerFoodN).toBe(next.lowerFoodN);
});

it("draws a compelled strip between its actual supports when both lie above the feed plane",()=>{
  const node=(cell:number,lo:number,hi:number):ReducedNode=>({cell,lo,hi,x:200,z:cell*3,r:200,metric:1,
    referenceArc:0,cosPlane:1,total:1,mask:1,upperCos:1,lowerCos:1});
  const nodes=[node(0,4,10),node(1,11,20)];
  const geometry:ReducedGeometry={grid:{nx:2,nz:1},spacing:3,
    sites:nodes.map(n=>({node:n,projectedAreaMm2:1,exitDistanceMm:3})),patchColumns:[],
    feed:{leaves:[{thickness:1}]},setup:{stiffnessNPerMm3:10,torqueNm:160},referenceRadius:200,
    initialClosureMm:0,checkThroughMm:1,material:{compressionModulusMPa:4,crushYieldMPa:.35,crushHardeningMPa:.6,
      maxPlasticStrain:.72,minimumThicknessFraction:.12,membraneModulusMPa:28,tearStrengthMPa:2,tearEnergyNPerMm:.35}};
  const state:ReducedCaptureState={sites:new Float64Array(nodes.flatMap(n=>[n.hi-n.lo,1,1,1,200,1,1,0,0,1,1,.5,1,1,3,-1])),
    history:new Float64Array([0,1,0,0,0,0,0,0,0,1,0,0,0,0,0,0]),
    strips:new Float64Array([0,1,-2,0,3,1,1,1,0,0,1,.5,200,1]),stripHistory:new Float64Array(7),
    directWear:new Float64Array(),damage:new Float64Array(2),cells:[0,1],n:2,m:1};
  const point:ReducedTracePoint={phase:"closing",closureMm:0,torqueNm:0,upperFoodN:0,lowerFoodN:0,directN:0,
    upperDoseNmm:0,lowerDoseNmm:0,escapedMm3:0,brokenStrips:0,upperProjectedN:0,lowerProjectedN:0,
    directTorqueNm:0,stripTorqueNm:0,localTorqueNm:0,frictionTorqueNm:0};
  const capture=createReducedPreviewCapture(geometry,[0,0,0],0,[200,0,0],[]);
  capture.capture.onFrame(point,state);
  const positions=capture.finish(0,false).frames[0].stripPositions;
  const upperHeight=200*Math.atan2(positions[1],positions[0]);
  const lowerHeight=200*Math.atan2(positions[4],positions[3]);
  expect(upperHeight).toBeCloseTo(9.5,5);
  expect(lowerHeight).toBeCloseTo(11.5,5);
  expect(lowerHeight-upperHeight).toBeCloseTo(2,5);
});

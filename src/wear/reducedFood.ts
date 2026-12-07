import type {HingeWearState} from "./hingeClosure";
import {inspectSlidingContactOrientation} from "./slidingWear";
import {applyBiteWearFeedback,captureWearTargets,currentCapSlopes,type FoodExposure} from "./reducedFoodWear";
import {edgeDistance} from "./reducedFootprint";
import {prepareReducedModel,runReducedBite,type ReducedGeometry,type ReducedNode,type ReducedPatch,type ReducedSite} from "./reducedFoodKernel.mjs";
import {createReducedPreviewCapture} from "./reducedFoodPreview";
import {bundleBounds,bundleMask,createBundleBlades,normalizeBundleVariation,type ReducedBundleVariation} from "./reducedBundle";
import {normalizeReducedFoodMaterial,normalizeReducedFoodLaw,validateEffectiveFoodMaterial,type ReducedFoodMaterial,type ReducedFoodLaw} from "./reducedFoodMaterial";

export interface ReducedFoodOptions {
  food:boolean;
  torqueNm:number;
  stiffnessNPerMm3:number;
  maxClosureMm:number;
  initialClosureMm?:number;
  stepMm?:number;
  material?:ReducedFoodMaterial;
  foodLaw?:ReducedFoodLaw;
  /** Legacy experiment override; GUI runs use material.abrasionCoefficientMm2PerN. */
  coefficientMm2PerN?:number;
  /** Centre [X, feed plane Y, Z] of the middle blade in configured world coordinates (mm). */
  feedCenter?:[number,number,number];
  bundleVariation?:ReducedBundleVariation;
  /** Zero-based next bite, for an independent preview on an existing worn state. */
  initialBiteIndex?:number;
  /** Local mode is retained for controlled comparisons with earlier runs. */
  connectivity?:"neighbor"|"local";
  /** API-only alternatives for contact diagnostics. The GUI retains penalty
   * contact; rigid retained food is not a validated plant-flow model. */
  contactMode?:"penalty"|"rigid"|"rigid-retained";
  /** Legacy removal is API-only, for comparisons with the former untracked escape rule. */
  transportMode?:"retained"|"legacy";
}
export type ReducedWearLedger=Record<"food"|"direct",Record<"upper"|"lower",Float64Array>>;
const rowNames=["upper","lower"] as const, mechanisms=["direct","food"] as const;

let loading:Promise<WebAssembly.Module>|undefined;
export function loadReducedFoodModule():Promise<WebAssembly.Module> {
  if(!loading) loading=(async()=>{
    const response=await fetch(new URL("./reducedFood.wasm",import.meta.url));
    if(!response.ok)throw Error("Unable to load the food simulation kernel ("+response.status+").");
    return WebAssembly.compile(await response.arrayBuffer());
  })().catch(error=>{loading=undefined;throw error;});
  return loading;
}

function defaultFeedCenter(state:HingeWearState):[number,number,number] {
  const {grid,hinge}=state;
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  // Place the stack across the footprint of nearby opposing crowns in their
  // configured world frame. A translated scan carries its food placement with it.
  const maxGap=state.firstContactClosure+4;
  for(let cell=0;cell<state.columns.length;cell++){
    const c=state.columns[cell],upper=c.upper[c.upperStart],lower=c.lower[c.lowerEnd];
    if(!upper||!lower||upper.min-lower.max>maxGap)continue;
    const r=grid.originX+(cell%grid.nx+.500013)*grid.spacing;
    const angle=((upper.min+lower.max)/2-state.initialOpening)/hinge.referenceRadius;
    const xyz=[hinge.origin[0]+r*Math.cos(angle),hinge.origin[1]+r*Math.sin(angle),
      grid.originZ+(Math.floor(cell/grid.nx)+.500029)*grid.spacing];
    for(let axis=0;axis<3;axis++){lo[axis]=Math.min(lo[axis],xyz[axis]);hi[axis]=Math.max(hi[axis],xyz[axis]);}
  }
  if(!lo.every(Number.isFinite))return [...hinge.rearPoint];
  return [(lo[0]+hi[0])/2,(lo[1]+hi[1])/2,(lo[2]+hi[2])/2];
}

function updateFace(node:ReducedNode,state:HingeWearState) {
  const c=state.columns[node.cell],upper=c.upper[c.upperStart],lower=c.lower[c.lowerEnd],m=node.metric;
  node.lo=lower?m*(lower.max-node.referenceArc):-Infinity;
  node.hi=upper?m*(upper.min-node.referenceArc):Infinity;
  for(const side of rowNames){
    const [a,b]=currentCapSlopes(state,side,node.cell);
    node[side==="upper"?"upperCos":"lowerCos"]=1/Math.hypot(1,m*Math.hypot(a,b));
  }
}
function updatePair(patch:ReducedPatch,state:HingeWearState) {
  const {cell}=patch,grid=state.grid;
  const col=state.columns[cell],upper=col.upper[col.upperStart],lower=col.lower[col.lowerEnd];
  if(!upper||!lower){patch.freeGapArc=Infinity;return;}
  const r=grid.originX+(cell%grid.nx+.500013)*grid.spacing,m=r/state.hinge.referenceRadius;
  const slope=inspectSlidingContactOrientation(state,cell)!;
  const cos=1/Math.hypot(1,m*slope.x.slope,m*slope.z.slope);
  patch.freeGapArc=upper.min-lower.max;
  patch.tangentialRate=m*Math.sqrt(Math.max(0,1-cos*cos));patch.normalRate=m*cos;
  patch.lever=r*cos;patch.area=grid.spacing**2/cos;
}
function freshLedger(n:number):ReducedWearLedger {
  const rows=()=>({upper:new Float64Array(n),lower:new Float64Array(n)});
  return {food:rows(),direct:rows()};
}

/** Each invocation owns its food geometry, histories and mechanism ledgers. The
 * input tooth state can be shared between wet and dry runs. Only a fully closed
 * and reopened bite commits wear. Physical food history restarts every bite. */
export function createReducedFoodRun(initial:HingeWearState,options:ReducedFoodOptions,module:WebAssembly.Module) {
  const material=normalizeReducedFoodMaterial(options.material);
  const foodLaw=normalizeReducedFoodLaw(options.foodLaw);
  if(options.food&&foodLaw==="effective")validateEffectiveFoodMaterial(material);
  const feed={leaves:[{thickness:material.leafThicknessMm}]};
  const maxClosure=options.maxClosureMm,stepMm=options.stepMm??.1,
    coefficient=options.coefficientMm2PerN??material.abrasionCoefficientMm2PerN;
  const contactMode=options.contactMode??"penalty";
  if(!initial.hinge||!initial.slidingWear||initial.patches||initial.chipThickness||initial.contactSpread)
    throw Error("The simplified food solver needs a hinged grid prepared with sliding normals, exact contact and zero chipping.");
  if(![maxClosure,stepMm,options.torqueNm,options.stiffnessNPerMm3].every(x=>Number.isFinite(x)&&x>0)||
    !Number.isFinite(coefficient)||coefficient<0)
    throw Error("Invalid closure, step, torque, stiffness or wear coefficient.");
  const variation=normalizeBundleVariation(options.bundleVariation);
  let bite=options.initialBiteIndex??0;
  if(!Number.isSafeInteger(bite)||bite<0)throw Error("Invalid initial bundle bite index.");
  const baseOpening=options.initialClosureMm??-4;
  let state=initial,initialClosureMm=baseOpening;
  if(!Number.isFinite(initialClosureMm)||initialClosureMm>0)throw Error("Food starting closure must be finite and at or below zero.");
  const center=options.feedCenter??defaultFeedCenter(state);
  if(center.length!==3||!center.every(Number.isFinite))throw Error("Food placement must have three finite coordinates.");
  const grid=state.grid,{spacing,nx,nz}=grid,{origin,referenceRadius}=state.hinge;
  const candidates:ReducedSite[]=[],patchColumns:ReducedPatch[]=[];
  const siteAt=new Map<number,ReducedSite>(),pairAt=new Map<number,ReducedPatch>();
  const dy=center[1]-origin[1];
  const bounds=bundleBounds(variation);
  for(let cell=0;cell<state.columns.length;cell++){
    const c=state.columns[cell],u=c.upper[c.upperStart],l=c.lower[c.lowerEnd];
    if(u&&l&&u.min-l.max<=maxClosure){
      const p={cell,freeGapArc:0,normalRate:0,tangentialRate:0,area:0,lever:0};
      updatePair(p,state);patchColumns.push(p);pairAt.set(cell,p);
    }
    if(!options.food)continue;
    const r=grid.originX+(cell%nx+.500013)*spacing;
    if(!(r>Math.abs(dy)))continue;
    const dx=Math.sqrt(r*r-dy*dy),x=origin[0]+dx,z=grid.originZ+(Math.floor(cell/nx)+.500029)*spacing;
    const dxFood=x-center[0],dzFood=z-center[2];
    if(dxFood<bounds[0]||dxFood>bounds[1]||dzFood<bounds[2]||dzFood>bounds[3])continue;
    const cosPlane=dx/r;
    const node={cell,r,x,z,metric:r/referenceRadius,referenceArc:Math.atan2(dy,dx)*referenceRadius+state.initialOpening,
      cosPlane,mask:0,total:0,lo:-Infinity,hi:Infinity,upperCos:1,lowerCos:1};
    updateFace(node,state);
    const site={node,projectedAreaMm2:spacing**2,exitDistanceMm:0};
    candidates.push(site);siteAt.set(cell,site);
  }
  const geometry:ReducedGeometry={grid,sites:[],patchColumns,
    spacing,material,feed,referenceRadius,initialOpening:state.initialOpening,
    setup:{stiffnessNPerMm3:options.stiffnessNPerMm3,torqueNm:options.torqueNm},initialClosureMm,checkThroughMm:Math.min(3,maxClosure)};
  const ledger=freshLedger(state.columns.length),surfaceLedger=freshLedger(state.columns.length);
  const volumes={direct:{upper:0,lower:0},food:{upper:0,lower:0}};
  let bundleIndex=-1,blades=createBundleBlades(variation,bite);

  function ensureBundle(){
    const index=variation.enabled?bite:0;
    if(bundleIndex===index)return;
    blades=createBundleBlades(variation,bite);
    const sites:ReducedSite[]=[];
    initialClosureMm=baseOpening;
    for(const site of candidates){
      const n=site.node,mask=bundleMask(blades,n.x-center[0],n.z-center[2]);
      n.mask=mask;
      if(!mask){n.total=0;continue;}
      const layers=(mask&1)+((mask>>1)&1)+((mask>>2)&1);
      n.total=layers*feed.leaves[0].thickness/n.cosPlane;
      sites.push(site);
      initialClosureMm=Math.min(initialClosureMm,(n.hi-n.lo-n.total)/n.metric);
    }
    if(sites.length){
      // Most footprint sites never enter the packed contact model. Preserve
      // the exact boundary query, but evaluate it only when a site is packed.
      // A new arrangement invalidates the cache; retries and previews reuse it.
      geometry.exitDistanceAt=edgeDistance(state,new Map(sites.map(s=>[s.node.cell,s.node])),center[1]);
      for(const site of sites)site.exitDistanceMm=-1;
    }else geometry.exitDistanceAt=undefined;
    geometry.sites=sites;geometry.initialClosureMm=initialClosureMm;
    bundleIndex=index;
  }
  ensureBundle();

  function step(){
    // Reuse cached tooth/chart geometry, replacing only the fresh food footprint.
    // Trial closures and previews reuse this exact counter-addressed bundle.
    ensureBundle();
    function simulate(){
      const packed=prepareReducedModel(geometry,{connectivity:options.connectivity??"neighbor",friction:material.friction,contactMode,
        transportMode:options.transportMode??"retained",foodLaw},module);
      return runReducedBite(packed,{stepMm});
    }
    let result=simulate();
    // Prediction is restricted to the known search interval during packing.
    // Extend from the same undamaged food and tooth state if the limit is beyond it.
    while(result.diagnostics.stopReason==="geometry-range"&&geometry.checkThroughMm<maxClosure){
      geometry.checkThroughMm=Math.min(maxClosure,geometry.checkThroughMm*2);
      result=simulate();
    }
    const rev=result.diagnostics.atReversal;
    if(![rev.torqueNm,rev.upperFoodN,rev.lowerFoodN,result.stopClosureMm].every(Number.isFinite))
      throw Error("Non-finite force in the simplified food calculation.");
    // A routing/packing failure is not a completed physical bite. Keep its
    // diagnostic forces for inspection but commit no geometry, dose, seed or
    // counter changes. A reached maximum closure is a legitimate bite stop.
    const completedBite=result.diagnostics.stopReason==="torque-limit"||
      result.diagnostics.stopReason==="rigid-contact"||
      result.diagnostics.stopReason==="food-packing-contact"||
      result.diagnostics.stopReason==="geometry-range"&&geometry.checkThroughMm>=maxClosure;
    function summary(){
      return {state,bite,completedBite,initialClosureMm,stopClosureMm:result.stopClosureMm,torqueNm:rev.torqueNm,
        upperFoodN:rev.upperFoodN,lowerFoodN:rev.lowerFoodN,directN:rev.directN,
        escapedMm3:result.diagnostics.escapedMm3,ledger,surfaceLedger,
        volumes:{direct:{...volumes.direct},food:{...volumes.food}},localEnergy:result.diagnostics.localEnergy,
        bridgeEnergy:result.diagnostics.bridgeEnergy,stopReason:result.diagnostics.stopReason,routingLimited:!completedBite,
        contactMode:result.diagnostics.contactMode,rigidContact:result.diagnostics.rigidContact,
        foodPackingContact:result.diagnostics.foodPackingContact,
        transport:result.diagnostics.transport,
        foodLaw,effectiveFood:result.diagnostics.effectiveFood,
        torqueLimited:["torque-limit","rigid-contact","food-packing-contact"].includes(result.diagnostics.stopReason)};
    }
    if(!completedBite)return summary();
    const doses=new Map<number,FoodExposure>();
    for(const row of rowNames){
      for(const [cell,dose] of result.rows[row].nativeDose){
        if(!doses.has(cell))doses.set(cell,{cell,upperDoseNmm:0,lowerDoseNmm:0});
        doses.get(cell)![row==="upper"?"upperDoseNmm":"lowerDoseNmm"]=dose;
      }
    }
    const before=state;
    const wear=applyBiteWearFeedback(before,captureWearTargets(before),{direct:result.directRecession,food:[...doses.values()]},coefficient);
    state={...wear.state,closure:0};
    for(const row of rowNames){
      for(const mechanism of mechanisms){
        volumes[mechanism][row]+=wear[mechanism][row].removedMm3;
        for(const [cell,v] of wear.perCell[mechanism][row]){
          ledger[mechanism][row][cell]+=v;
          surfaceLedger[mechanism][row][cell]+=v;
        }
      }
      const index=row==="upper"?"upperStart":"lowerEnd";
      for(const cell of wear.changedCells)if(before.columns[cell][index]!==state.columns[cell][index]){
        for(const mechanism of mechanisms)surfaceLedger[mechanism][row][cell]=0;
      }
    }
    const dirty=new Set<number>();
    for(const cell of wear.changedCells){
      const ix=cell%nx,iz=Math.floor(cell/nx);
      for(let dz=-1;dz<=1;dz++)for(let dx=-1;dx<=1;dx++)
        if(ix+dx>=0&&ix+dx<nx&&iz+dz>=0&&iz+dz<nz)dirty.add(cell+dx+dz*nx);
    }
    // Recession can only increase a free gap. Recompute live normals (including
    // diagonal neighbors) and promote newly exposed caps without repacking scans.
    for(const cell of dirty){
      const site=siteAt.get(cell),p=pairAt.get(cell);
      if(site)updateFace(site.node,state);
      if(p)updatePair(p,state);
    }
    bite++;
    return summary();
  }
  function preview(){
    // This independent solver owns its WASM histories. It never applies wear or
    // changes this session's state, ledgers, or completed-bite count.
    ensureBundle();
    let horizon=geometry.checkThroughMm;
    while(true){
      const previewGeometry={...geometry,checkThroughMm:horizon};
      const recorder=createReducedPreviewCapture(previewGeometry,origin,state.initialOpening,center,blades,foodLaw);
      const result=runReducedBite(prepareReducedModel(previewGeometry,{connectivity:options.connectivity??"neighbor",friction:material.friction,contactMode,
        transportMode:options.transportMode??"retained",foodLaw},module),{stepMm,capture:recorder.capture});
      if(result.diagnostics.stopReason!=="geometry-range"||horizon>=maxClosure)
        return {...recorder.finish(result.stopClosureMm,["torque-limit","rigid-contact","food-packing-contact"].includes(result.diagnostics.stopReason)),
          routingLimited:!["torque-limit","rigid-contact","food-packing-contact","geometry-range"].includes(result.diagnostics.stopReason),
          contactMode:result.diagnostics.contactMode,stopReason:result.diagnostics.stopReason,rigidContact:result.diagnostics.rigidContact,
          foodPackingContact:result.diagnostics.foodPackingContact,
          transport:result.diagnostics.transport,
          foodLaw,effectiveFood:result.diagnostics.effectiveFood,
          bundleBiteNumber:bite+1,bundleSeed:variation.seed,bundleVaried:variation.enabled};
      horizon=Math.min(maxClosure,horizon*2);
    }
  }
  return {step,preview,feedCenter:center,get initialClosureMm(){return initialClosureMm;}};
}

export function createReducedFoodPreview(state:HingeWearState,options:ReducedFoodOptions,module:WebAssembly.Module){
  return createReducedFoodRun(state,{...options,food:true},module).preview();
}

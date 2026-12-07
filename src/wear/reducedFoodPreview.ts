import type { ReducedCaptureState, ReducedGeometry, ReducedNode, ReducedTracePoint, ReducedTransportDiagnostics,ReducedEffectiveFoodDiagnostics } from "./reducedFoodKernel.mjs";
import type {ReducedFoodLaw} from "./reducedFoodMaterial";

/** Sampled accepted states from one independent reduced-food bite.
 * Positions reconstruct the solver's equilibrated local food coordinate. They are
 * a visualization of compression sites and tensile strips, not a shell mesh. */
export interface ReducedFoodPreviewFrame {
  phase: "closing" | "opening";
  closureMm: number;
  angleDegrees: number;
  torqueNm: number;
  upperFoodN: number;
  lowerFoodN: number;
  escapedMm3: number;
  /** XYZ centres, one per sampled compression site. */
  sitePositions: Float32Array;
  /** Unit direction of the local hinge arc, XYZ per site. */
  siteAxis: Float32Array;
  siteThicknessMm: Float32Array;
  siteCoverage: Float32Array;
  sitePressureMPa: Float32Array;
  siteDamage: Float32Array;
  /** Two path endpoints, six XYZ values per local strip or neighboring bridge segment. */
  stripPositions: Float32Array;
  stripLoadN: Float32Array;
  stripDamage: Float32Array;
  /** Zero marks an unavailable route; never draw it, including in x-ray. */
  stripClear?: Uint8Array;
  bridgeStats?: {potential:number;clear:number;loaded:number;torn:number;pulled:number;maxPullThroughMm:number;displayed:number};
}

export interface ReducedFoodPreview {
  bundleBiteNumber?: number;
  bundleSeed?: number;
  bundleVaried?: boolean;
  frames: ReducedFoodPreviewFrame[];
  /** Closed initial footprint outlines, XYZ line-segment pairs. */
  leafOutlinePositions: Float32Array;
  feedCenter: [number, number, number];
  gridSpacingMm: number;
  totalSites: number;
  sampledSites: number;
  totalStrips: number;
  sampledStrips: number;
  totalBridges?: number;
  sampledBridges?: number;
  initialClosureMm: number;
  stopClosureMm: number;
  torqueLimited: boolean;
  routingLimited?: boolean;
  transport?: ReducedTransportDiagnostics;
  foodLaw?:ReducedFoodLaw;
  effectiveFood?:ReducedEffectiveFoodDiagnostics;
}

interface BladeOutline {dx:number;dz:number;length:number;width:number;cos:number;sin:number}

function sampleIndices(count:number,limit=800):number[] {
  const sampled=Math.min(count,limit);
  return Array.from({length:sampled},(_,i)=>Math.floor((i+.5)*count/sampled));
}

/** Keep complete solver routes. Skipping vertices would draw uncertified chords
 * through teeth, so the display budget limits route count instead of bend count. */
function captureBridgeRoutes(state:ReducedCaptureState,origin:[number,number,number],segmentBudget:number){
  const nb=state.nb??0,history=state.bridgeHistory,bridges=state.bridges;
  const positions:number[]=[],loads:number[]=[],damage:number[]=[];
  const stats={potential:nb,clear:0,loaded:0,torn:0,pulled:0,maxPullThroughMm:0,displayed:0};
  const loaded:number[]=[],clear:number[]=[];
  const routes=state.bridgeRoutes,offsets=state.bridgeRouteOffsets;
  let totalSegments=0;
  const routeRange=(i:number)=>{
    const start=offsets?.[i]??0;
    const end=state.bridgeRouteCounts?start+3*state.bridgeRouteCounts[i]:offsets?.[i+1]??start;
    return {start,end,count:(end-start)/3-1};
  };
  if(history&&bridges)for(let i=0;i<nb;i++){
    const h=12*i,pull=Math.max(0,history[h+1]);
    if(pull>1e-8)stats.pulled++;
    if(history[h+3]>=1-1e-6)stats.torn++;
    stats.maxPullThroughMm=Math.max(stats.maxPullThroughMm,pull);
    const route=routeRange(i);
    if(routes&&offsets&&Number.isInteger(route.count)&&route.count>0)totalSegments+=route.count;
    if(history[h+5]!==0||route.count<1)continue;
    stats.clear++;
    if(history[h+4]>1e-8){stats.loaded++;loaded.push(i);}else clear.push(i);
  }
  if(history&&routes&&offsets)for(const bucket of [loaded,clear]){
    // Samples are evenly distributed within each priority class, with loaded
    // clear paths first. Never use blocked paths to fill the remaining budget.
    for(const picked of sampleIndices(bucket.length,64-stats.displayed)){
      const i=bucket[picked],h=12*i,{start,end,count}=routeRange(i);
      if(!Number.isInteger(start)||!Number.isInteger(count)||start<0||end>routes.length||count<1||
        loads.length+count>segmentBudget)continue;
      if(!routes.subarray(start,end).every(Number.isFinite))continue;
      for(let point=start;point<end-3;point+=3){
        positions.push(origin[0]+routes[point],origin[1]+routes[point+1],routes[point+2],
          origin[0]+routes[point+3],origin[1]+routes[point+4],routes[point+5]);
        loads.push(Math.max(0,history[h+4]));
        damage.push(Math.max(0,Math.min(1,history[h+3])));
      }
      stats.displayed++;
    }
  }
  return {positions,loads,damage,stats,totalSegments};
}

/** Reconstruction only. All forces and histories are read from accepted WASM states. */
export function createReducedPreviewCapture(geometry:ReducedGeometry,origin:[number,number,number],
  initialOpening:number,feedCenter:[number,number,number],blades:readonly BladeOutline[],foodLaw:ReducedFoodLaw="connected") {
  const nodes=new Map((geometry.transportNodes??geometry.sites.map(site=>site.node)).map(node=>[node.cell,node]));
  const frames:ReducedFoodPreviewFrame[]=[];
  let siteIndices:number[]|undefined,stripIndices:number[]|undefined,totalSites=0,totalStrips=0;
  let totalBridges=0,sampledBridges=0,sampledStrips=0;
  const outlines:number[]=[];
  for(const blade of blades){
    const point=(angle:number)=>{
      const x=blade.length/2*Math.cos(angle),z=blade.width/2*Math.sin(angle);
      return [feedCenter[0]+blade.dx+x*blade.cos-z*blade.sin,feedCenter[1],
        feedCenter[2]+blade.dz+x*blade.sin+z*blade.cos];
    };
    for(let segment=0;segment<64;segment++)outlines.push(...point(segment*Math.PI/32),...point((segment+1)*Math.PI/32));
  }
  function world(node:ReducedNode,height:number):[number,number,number] {
    const angle=(node.referenceArc+height/node.metric-initialOpening)/geometry.referenceRadius;
    return [origin[0]+node.r*Math.cos(angle),origin[1]+node.r*Math.sin(angle),node.z];
  }
  function endpoints(index:number,q:number,state:ReducedCaptureState) {
    const node=nodes.get(state.cells[index])!;
    const packed=index*16,directIndex=state.sites[packed+15];
    // Material thickness travels with the leaf. An initially empty receiver
    // has node.total=0 and must not erase the transported material in preview.
    const thickness=state.sites[packed+2];
    const wear=directIndex<0?0:state.directWear[directIndex];
    const compression=Math.max(0,thickness+node.metric*(q-state.sites[packed]-wear));
    const share=state.sites[packed+11];
    const local=index*(state.localContactStride??0);
    const free=state.localContact&&state.localContact[local+6]===0&&state.localContact[local+7]===0;
    // With both contacts unloaded, the force solve leaves the centre arbitrary.
    // Preserve the feed-plane position inside the actual shrunken-food clearance
    // window instead of displaying its arbitrary zero-force solver coordinate.
    const upperCompression=state.localState?.[4*index+(free?2:0)]??share*compression;
    const lowerCompression=state.localState?.[4*index+(free?3:1)]??(1-share)*compression;
    const upper=node.hi+.5*node.metric*wear-thickness/2+upperCompression;
    const lower=node.lo+node.metric*q-.5*node.metric*wear+thickness/2-lowerCompression;
    return {node,upper,lower,thickness,depth:thickness+node.metric*(q-state.sites[packed]-wear)};
  }
  function onFrame(point:ReducedTracePoint,state:ReducedCaptureState) {
    if(!siteIndices){
      totalSites=state.n;
      totalBridges=state.bridges&&state.bridgeHistory ? state.nb??0 : 0;
      totalStrips=state.m;
      // Leave the larger share of the segment budget for complete routes.
      const localQuota=totalBridges?Math.min(state.m,400):Math.min(state.m,800);
      siteIndices=sampleIndices(totalSites);stripIndices=sampleIndices(state.m,localQuota);
    }
    const n=siteIndices.length,localCount=stripIndices!.length;
    const routeCapture=captureBridgeRoutes(state,origin,4000-localCount);
    const m=localCount+routeCapture.loads.length;
    sampledStrips=Math.max(sampledStrips,m);
    sampledBridges=Math.max(sampledBridges,routeCapture.stats.displayed);
    totalStrips=Math.max(totalStrips,state.m+routeCapture.totalSegments);
    const frame:ReducedFoodPreviewFrame={phase:point.phase,closureMm:point.closureMm,
      angleDegrees:(point.closureMm-initialOpening)/geometry.referenceRadius*180/Math.PI,
      torqueNm:point.torqueNm,upperFoodN:point.upperFoodN,lowerFoodN:point.lowerFoodN,escapedMm3:point.escapedMm3,
      sitePositions:new Float32Array(n*3),siteAxis:new Float32Array(n*3),siteThicknessMm:new Float32Array(n),
      siteCoverage:new Float32Array(n),sitePressureMPa:new Float32Array(n),siteDamage:new Float32Array(n),
      stripPositions:new Float32Array(m*6),stripLoadN:new Float32Array(m),stripDamage:new Float32Array(m),
      stripClear:new Uint8Array(m)};
    for(let sample=0;sample<n;sample++){
      const i=siteIndices[sample],{node,upper,lower,depth,thickness}=endpoints(i,point.closureMm,state);
      // An unloaded site stays at the feed plane until a cap displaces it.
      const center=Math.max(lower,Math.min(upper,0));
      const position=world(node,center),angle=(node.referenceArc+center/node.metric-initialOpening)/geometry.referenceRadius;
      const retained=state.history[8*i+1];
      const contact=i*(state.localContactStride??0);
      const pressure=(state.localContact
        ?(state.localContact[contact+6]+state.localContact[contact+7])/2
        :Math.max(0,state.sites[16*i+9]*(depth-state.history[8*i]),
          state.sites[16*i+10]*(depth-(1-geometry.material.minimumThicknessFraction)*thickness)))+
          (state.foodConstraintPressures?.[i]??0);
      frame.sitePositions.set(position,sample*3);frame.siteAxis.set([-Math.sin(angle),Math.cos(angle),0],sample*3);
      frame.siteCoverage[sample]=retained;frame.sitePressureMPa[sample]=pressure;
      frame.siteDamage[sample]=state.damage[i];
      frame.siteThicknessMm[sample]=foodLaw==="effective"&&state.localState
        ? Math.max(0,thickness-state.localState[4*i]-state.localState[4*i+1])
        : Math.max(geometry.material.minimumThicknessFraction*thickness,
          thickness-state.history[8*i]-pressure*thickness/geometry.material.compressionModulusMPa);
    }
    for(let sample=0;sample<localCount;sample++){
      const i=stripIndices![sample],offset=14*i;
      // Legacy captures may mark an unavailable local strip with a negative value.
      if(state.stripHistory[7*i]<0)continue;
      frame.stripClear![sample]=1;
      const u=endpoints(state.strips[offset],point.closureMm,state),l=endpoints(state.strips[offset+1],point.closureMm,state);
      // Compelled rise must match stripHeight in the kernel, even when both
      // supports lie to the same side of the initial feeding plane.
      const supported=l.lower>u.upper;
      const resting=Math.max(l.lower,Math.min(u.upper,0));
      frame.stripPositions.set(world(u.node,supported?u.upper:resting),sample*6);
      frame.stripPositions.set(world(l.node,supported?l.lower:resting),sample*6+3);
      frame.stripLoadN[sample]=state.stripHistory[7*i+5];
      const wc=2*geometry.material.tearEnergyNPerMm/geometry.material.tearStrengthMPa;
      frame.stripDamage[sample]=state.stripFracture?Math.min(1,state.stripFracture[3*i+2]/wc):0;
    }
    frame.stripPositions.set(routeCapture.positions,6*localCount);
    frame.stripLoadN.set(routeCapture.loads,localCount);
    frame.stripDamage.set(routeCapture.damage,localCount);
    frame.stripClear!.fill(1,localCount);
    if(state.bridges&&state.bridgeHistory)frame.bridgeStats=routeCapture.stats;
    frames.push(frame);
  }
  return {capture:{maxFrames:48,onFrame},finish(stopClosureMm:number,torqueLimited:boolean):ReducedFoodPreview {
    return {frames,foodLaw,leafOutlinePositions:new Float32Array(outlines),feedCenter:[...feedCenter],gridSpacingMm:geometry.spacing,
      totalSites,sampledSites:siteIndices?.length??0,totalStrips,sampledStrips,totalBridges,sampledBridges,
      initialClosureMm:geometry.initialClosureMm,stopClosureMm,torqueLimited};
  }};
}

import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {prepareReducedModel,runReducedBite,type ReducedGeometry} from '../src/wear/reducedFoodKernel.mjs';
const module=new WebAssembly.Module(new Uint8Array(readFileSync('src/wear/reducedFood.wasm')));

function corridor(strength=2,obstacle=-.1):ReducedGeometry{
  const sites=Array.from({length:13},(_,cell)=>{
    const r=200+cell,anchor=cell===0||cell===12;
    return {node:{cell,x:r,z:0,r,metric:r/200,referenceArc:0,cosPlane:1,total:.24,mask:1,
      lo:cell===0?-.8:anchor?-.2:cell===6?obstacle:-20,hi:cell===0?-.2:anchor?.4:20,upperCos:1,lowerCos:1},
      projectedAreaMm2:1,exitDistanceMm:5};
  });
  return {grid:{nx:13,nz:1},spacing:1,sites,patchColumns:[],feed:{leaves:[{thickness:.24}]},
    referenceRadius:200,initialOpening:0,initialClosureMm:-1,checkThroughMm:.5,
    setup:{torqueNm:1000,stiffnessNPerMm3:47.2},material:{compressionModulusMPa:4,crushYieldMPa:.35,
      crushHardeningMPa:.6,maxPlasticStrain:.72,minimumThicknessFraction:.12,membraneModulusMPa:28,
      tearStrengthMPa:strength,tearEnergyNPerMm:.35}};
}
function solve(geometry:ReducedGeometry,friction=.25){
  const frames:any[]=[];
  const result=runReducedBite(prepareReducedModel(geometry,{connectivity:'neighbor',friction},module),{
    stepMm:.01,capture:{maxFrames:400,onFrame:(point,state)=>frames.push({point:{...point},
      history:state.bridgeHistory!.slice(),routes:state.bridgeRoutes!.slice(),offsets:state.bridgeRouteOffsets!.slice(),
      counts:state.bridgeRouteCounts!.slice()})}});
  return {result,frames};
}

type Point=[number,number];
const cross=(a:Point,b:Point,p:Point)=>(b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]);
function onSegment(a:Point,b:Point,p:Point){
  const tolerance=1e-7;
  return Math.abs(cross(a,b,p))<=tolerance*Math.max(1,Math.hypot(b[0]-a[0],b[1]-a[1]))&&
    p[0]>=Math.min(a[0],b[0])-tolerance&&p[0]<=Math.max(a[0],b[0])+tolerance&&
    p[1]>=Math.min(a[1],b[1])-tolerance&&p[1]<=Math.max(a[1],b[1])+tolerance;
}
function inside(p:Point,polygon:Point[]){
  let result=false;
  for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
    const a=polygon[j],b=polygon[i];
    if(onSegment(a,b,p))return true;
    if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])result=!result;
  }
  return result;
}
function properCrossing(a:Point,b:Point,c:Point,d:Point){
  const ab=1e-8*Math.max(1,Math.hypot(b[0]-a[0],b[1]-a[1]));
  const cd=1e-8*Math.max(1,Math.hypot(d[0]-c[0],d[1]-c[1]));
  const ac=cross(a,b,c),ad=cross(a,b,d),ca=cross(c,d,a),cb=cross(c,d,b);
  return ((ac>ab&&ad<-ab)||(ac<-ab&&ad>ab))&&((ca>cd&&cb<-cd)||(ca<-cd&&cb>cd));
}
function corridorPolygon(geometry:ReducedGeometry,q:number,freeStart:Point,freeEnd:Point):Point[]{
  const cap=(upper:boolean)=>geometry.sites.map(({node:n}):Point=>{
    const arc=n.referenceArc+(upper?n.hi:n.lo)/n.metric+(upper?0:q);
    const angle=(arc-(geometry.initialOpening??0))/geometry.referenceRadius;
    return [n.r*Math.cos(angle),n.r*Math.sin(angle)];
  });
  // The physical cap chains are joined through the actual free feed points.
  // A straight chord between the end caps would cut inside the radius arc on
  // which that free endpoint lies, creating an artificial end-wall intrusion.
  return [...cap(false),freeEnd,...cap(true).reverse(),freeStart];
}

it('routes around an intervening crown and keeps every rendered segment outside tooth material',()=>{
  const geometry=corridor(),{frames}=solve(geometry);
  expect(frames.some(f=>f.point.loadedBridges>0)).toBe(true);
  for(const frame of frames){
    const xyz=frame.routes;
    for(let bridge=0;bridge<frame.counts.length;bridge++){
      if(frame.history[12*bridge+5])continue;
      const start=frame.offsets[bridge],count=frame.counts[bridge];
      expect(count).toBeGreaterThanOrEqual(2);
      expect(start+3*count).toBeLessThanOrEqual(frame.offsets[bridge+1]);
      const last=start+3*(count-1);
      const polygon=corridorPolygon(geometry,frame.point.closureMm,
        [xyz[start],xyz[start+1]],[xyz[last],xyz[last+1]]);
      // Padded route capacity is not geometry. Check only accepted vertices.
      for(let p=0;p<count-1;p++){
        const index=start+3*p,a:Point=[xyz[index],xyz[index+1]],b:Point=[xyz[index+3],xyz[index+4]];
        for(let j=0;j<=4;j++){
          const t=j/4;
          const sample:Point=[a[0]*(1-t)+b[0]*t,a[1]*(1-t)+b[1]*t];
          expect(inside(sample,polygon),JSON.stringify({q:frame.point.closureMm,bridge,p,count,a,b,sample,polygon})).toBe(true);
        }
        // Sampling alone can miss a thin excursion through a tooth. Also test
        // every reconstructed cap/boundary edge for an actual crossing.
        for(let j=0;j<polygon.length;j++)expect(properCrossing(a,b,polygon[j],polygon[(j+1)%polygon.length])).toBe(false);
      }
    }
  }
});
it('allows weak-grip pull-through instead of building tensile load',()=>{
  const held=solve(corridor(),.25),loose=solve(corridor(),1e-5);
  const peak=(run:ReturnType<typeof solve>)=>Math.max(...run.frames.map(f=>f.point.peakBridgeN));
  expect(peak(held)).toBeGreaterThan(peak(loose)*10);
  expect(Math.max(...loose.frames.map(f=>f.history[1]))).toBeGreaterThan(0);
  expect(loose.result.rows.upper.doseNmm).toBeGreaterThan(0);
  expect(loose.result.rows.lower.doseNmm).toBeGreaterThan(0);
});
it('tears a weak brittle held ribbon irreversibly and carries no post-rupture tension',()=>{
  const geometry=corridor(.0001);geometry.material.tearEnergyNPerMm=1e-10;
  const {frames}=solve(geometry,.25);
  const torn=frames.findIndex(f=>f.history[3]>=1-1e-9);
  expect(torn).toBeGreaterThanOrEqual(0);
  for(const frame of frames.slice(torn))expect(frame.history[4]).toBe(0);
});
it('keeps an inclined positive-gap corridor connected instead of inventing vertical cell walls',()=>{
  const geometry=corridor();geometry.grid.nx=5;
  geometry.sites=geometry.sites.slice(0,5).map((site,cell)=>({...site,node:{...site.node,
    lo:-.5+.2*cell,hi:-.5+.2*cell+(cell===0||cell===4?.6:2)}}));
  const {result,frames}=solve(geometry);
  expect(result.diagnostics.stopReason).toBe('geometry-range');
  expect(result.stopClosureMm).toBeCloseTo(.5,10);
  expect(frames[0].point.clearBridges).toBeGreaterThan(0);
  for(const frame of frames)expect(frame.point.clearBridges).toBe(frames[0].point.clearBridges);
});

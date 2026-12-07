import {describe,it,expect} from "vitest";
import {BoxGeometry} from "three";
import {prepareHingeWear} from "../src/wear/hingeClosure";
import {foodContactResolutionInfo,normalizeFoodContactResolution,prepareFoodHingeWear} from "../src/wear/foodSubcells";
import {applyBiteWearFeedback,captureWearTargets} from "../src/wear/reducedFoodWear";
import type {WearGeometry} from "../src/wear/engine";
import type {Vec3} from "../src/wear/crownRows";

function block(x0:number,x1:number,y0:number,y1:number,z0:number,z1:number):WearGeometry {
  const mesh=new BoxGeometry(x1-x0,y1-y0,z1-z0).translate((x0+x1)/2,(y0+y1)/2,(z0+z1)/2);
  return {positions:new Float32Array(mesh.attributes.position.array),indices:new Uint32Array(mesh.index!.array)};
}
function join(a:WearGeometry,b:WearGeometry):WearGeometry {
  const positions=new Float32Array(a.positions.length+b.positions.length);positions.set(a.positions);positions.set(b.positions,a.positions.length);
  const indices=new Uint32Array(a.indices!.length+b.indices!.length);indices.set(a.indices!);
  indices.set(Array.from(b.indices!,v=>v+a.positions.length/3),a.indices!.length);
  return {positions,indices};
}
const lower=block(0,4,-3,0,0,2),upper=block(0,4,5,7,0,2);
const hinge={distance:100,offset:0},rear:Vec3=[0,0,0],options={spacing:1,slidingWear:true};

describe("persistent food-contact subcells",()=>{
  it("keeps historical preparation exactly unchanged when refinement is omitted or standard",()=>{
    const expected=prepareHingeWear(upper,lower,options,hinge,rear);
    expect(prepareFoodHingeWear(upper,lower,options,hinge,rear)).toEqual(expected);
    expect(prepareFoodHingeWear(upper,lower,options,hinge,rear,"standard")).toEqual(expected);
    expect(foodContactResolutionInfo(1,"refined")).toEqual({resolution:"refined",subdivision:2,baseSpacing:1,effectiveSpacing:.5,areaSamplesPerCell:4});
    expect(normalizeFoodContactResolution()).toBe("standard");
    expect(()=>normalizeFoodContactResolution("unknown")).toThrow(/resolution/);
    expect(()=>foodContactResolutionInfo(0)).toThrow(/spacing/);
  });

  it("partitions the complete parent footprint and conserves radial sector measures",()=>{
    const coarse=prepareHingeWear(upper,lower,options,hinge,rear);
    const fine=prepareFoodHingeWear(upper,lower,options,hinge,rear,"refined");
    expect(fine.grid).toEqual({...coarse.grid,spacing:.5,nx:coarse.grid.nx*2,nz:coarse.grid.nz*2});
    expect(fine.columns.length).toBe(coarse.columns.length*4);
    for(let z=0;z<coarse.grid.nz;z++)for(let x=0;x<coarse.grid.nx;x++){
      let sectorMetric=0,weightedR=0,area=0;
      for(let dz=0;dz<2;dz++)for(let dx=0;dx<2;dx++){
        const child=(2*z+dz)*fine.grid.nx+2*x+dx;
        sectorMetric+=fine.columns[child].volumePerTravel!;
        area+=fine.grid.spacing**2;
        weightedR+=(fine.grid.originX+(2*x+dx+.5)*fine.grid.spacing)*fine.grid.spacing**2;
      }
      expect(area).toBe(coarse.grid.spacing**2);
      expect(weightedR/area).toBeCloseTo(coarse.grid.originX+(x+.5)*coarse.grid.spacing,12);
      expect(sectorMetric).toBeCloseTo(coarse.columns[z*coarse.grid.nx+x].volumePerTravel!,12);
    }
  });

  it("samples a previously missed narrow feature from original triangles and keeps its intervening void",()=>{
    const withNarrow=join(upper,block(1,3,2,3,.05,.45));
    const coarse=prepareFoodHingeWear(withNarrow,lower,options,hinge,rear,"standard");
    const fine=prepareFoodHingeWear(withNarrow,lower,options,hinge,rear,"refined");
    const parentX=2,parentZ=0,parent=parentZ*coarse.grid.nx+parentX;
    expect(coarse.columns[parent].upper).toHaveLength(1);
    for(let dx=0;dx<2;dx++){
      const covered=(2*parentZ)*fine.grid.nx+2*parentX+dx;
      const uncovered=(2*parentZ+1)*fine.grid.nx+2*parentX+dx;
      const caps=fine.columns[covered].upper;
      expect(caps).toHaveLength(2);expect(caps[0].max).toBeLessThan(caps[1].min);
      expect(fine.columns[uncovered].upper).toHaveLength(1);
      const radius=fine.grid.originX+(covered%fine.grid.nx+.500013)*fine.grid.spacing;
      expect(caps[0].min).toBeCloseTo(100*Math.asin(2/radius),8);
      expect(caps[0].max).toBeCloseTo(100*Math.asin(3/radius),8);
    }
  });

  it("persists wear on only the contacted child and preserves neighboring child material",()=>{
    const state=prepareFoodHingeWear(upper,lower,options,hinge,rear,"refined");
    const child=2*state.grid.nx+4,neighbors=[child+1,child+state.grid.nx,child+state.grid.nx+1];
    const before=state.columns[child].upper[0].min;
    const feedback=applyBiteWearFeedback(state,captureWearTargets(state),{direct:[],food:[{cell:child,upperDoseNmm:1,lowerDoseNmm:0}]},.001);
    expect(feedback.food.upper.removedMm3).toBeCloseTo(.001,12);
    expect(feedback.state.columns[child].upper[0].min).toBeGreaterThan(before);
    expect(feedback.state.columns[child].lower).toEqual(state.columns[child].lower);
    expect(feedback.state.columns[child].lower[0]).toBe(state.columns[child].lower[0]);
    for(const other of neighbors)expect(feedback.state.columns[other]).toBe(state.columns[other]);
    expect(state.columns[child].upper[0].min).toBe(before);
    const next=applyBiteWearFeedback(feedback.state,captureWearTargets(feedback.state),{direct:[],food:[{cell:child,upperDoseNmm:1,lowerDoseNmm:0}]},.001);
    expect(next.state.removedUpperVolume).toBeCloseTo(.002,12);
    for(const other of neighbors)expect(next.state.columns[other]).toBe(state.columns[other]);
  });

  it("seats the refined whole row once without changing interval thickness or assigning wear",()=>{
    const state=prepareFoodHingeWear(upper,lower,{...options,startingGap:.1},hinge,rear,"refined");
    expect(state.firstContactClosure).toBeCloseTo(.1,12);
    expect(state.removedUpperVolume).toBe(0);expect(state.removedLowerVolume).toBe(0);
    const raw=prepareFoodHingeWear(upper,lower,options,hinge,rear,"refined");
    for(let i=0;i<state.columns.length;i++)for(let j=0;j<state.columns[i].upper.length;j++){
      const a=state.columns[i].upper[j],b=raw.columns[i].upper[j];
      expect(a.min-b.min).toBeCloseTo(state.initialOpening,12);
      expect(a.max-a.min).toBeCloseTo(b.max-b.min,12);
    }
  });

  it("enforces the original memory budget before sampling a fourfold grid",()=>{
    const standard=prepareHingeWear(upper,lower,options,hinge,rear),maxColumns=standard.columns.length;
    expect(prepareFoodHingeWear(upper,lower,{...options,maxColumns},hinge,rear,"standard").columns.length).toBe(maxColumns);
    const progress:string[]=[];
    expect(()=>prepareFoodHingeWear(upper,lower,{...options,maxColumns,onProgress:(_,stage)=>progress.push(stage)},hinge,rear,"refined")).toThrow(/Refined contact.*columns.*Standard/);
    expect(progress).toEqual([]);
  });
});

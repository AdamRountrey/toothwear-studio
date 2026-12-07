import {expect,it} from "vitest";
import {prepareWearColumns,type Interval} from "../src/wear/engine";
import {currentCapSlopes,applyBiteWearFeedback,captureWearTargets} from "../src/wear/reducedFoodWear";

const cap=(min:number,max:number,slope:[number,number]=[0,0]):Interval=>
  ({min,max,initialMin:min,initialMax:max,initialMinSlope:[...slope],initialMaxSlope:[...slope]});
function fixture(nx=3,nz=3,spacing=.25){
  const n=nx*nz;
  return prepareWearColumns({originX:200,originZ:0,nx,nz,spacing},
    {columns:Array.from({length:n},()=>[cap(2,12)]),openColumns:0},
    {columns:Array.from({length:n},()=>[cap(-10,0)]),openColumns:0},{spacing,slidingWear:true},200);
}

it("resolves the exposed flanks of a proud cell symmetrically on both rows",()=>{
  const s=fixture();
  for(let i=0;i<s.columns.length;i++)if(i!==4){
    s.columns[i].upper[0].min+=1;
    s.columns[i].lower[0].max-=1;
  }
  for(const row of ["upper","lower"] as const){
    const slopes=currentCapSlopes(s,row,4);
    expect(slopes.map(Math.abs)).toEqual([4,4]);
  }
  // The normal reconstruction itself never trims or moves material.
  expect(s.columns[4].upper[0].min).toBe(2);
  expect(s.columns[4].lower[0].max).toBe(0);
});

it("does not infer flank abrasion into a recessed pit or a flat head-on surface",()=>{
  const s=fixture();
  for(const row of ["upper","lower"] as const)expect(currentCapSlopes(s,row,4)).toEqual([0,0]);
  s.columns[4].upper[0].min+=1;
  s.columns[4].lower[0].max-=1;
  for(const row of ["upper","lower"] as const)expect(currentCapSlopes(s,row,4)).toEqual([0,0]);
});

it("reconstructs a worn flat facet without residual curvature from original scan normals",()=>{
  const s=fixture(3,1,1);
  for(let i=0;i<3;i++){
    const h=[0,1,8][i],g=[0,3,12][i];
    s.columns[i].upper[0]={...cap(h,20,[g,0]),min:10};
    s.columns[i].lower[0]={...cap(-20,-h,[-g,0]),max:-10};
  }
  expect(currentCapSlopes(s,"upper",1)).toEqual([0,0]);
  expect(currentCapSlopes(s,"lower",1)).toEqual([0,0]);
});

it("preserves a plane's inclination and excludes disconnected material",()=>{
  const s=fixture(3,1,1);
  for(let i=0;i<3;i++){
    s.columns[i].upper[0]={...cap(i*.7,20,[.7,.2]),min:i*.7+1};
    s.columns[i].lower[0]={...cap(-20,i*.7,[.7,.2]),max:i*.7-1};
  }
  for(const row of ["upper","lower"] as const){
    for(let cell=0;cell<3;cell++)expect(currentCapSlopes(s,row,cell)[0]).toBeCloseTo(.7,12);
    expect(currentCapSlopes(s,row,1)[1]).toBe(.2); // unsupported scan direction
  }
  s.columns[0].upper[0]=cap(30,31,[0,0]);
  s.columns[2].upper=[];
  expect(currentCapSlopes(s,"upper",1)).toEqual([.7,.2]);
});

it("preserves measured unworn normals and applies only the row's actual loaded wear dose",()=>{
  const s=fixture();
  s.columns[4].upper[0].initialMinSlope=[.4,-.3];
  expect(currentCapSlopes(s,"upper",4)).toEqual([.4,-.3]);
  const result=applyBiteWearFeedback(s,captureWearTargets(s),
    {direct:[],food:[{cell:4,upperDoseNmm:2,lowerDoseNmm:0}]},.001);
  expect(result.food.upper.removedMm3).toBeCloseTo(.002,12);
  expect(result.food.lower.removedMm3).toBe(0);
  expect(result.changedCells).toEqual(Uint32Array.of(4));
  expect(s.columns[4].upper[0].min).toBe(2);
});

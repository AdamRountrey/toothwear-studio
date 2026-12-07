import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
import {prepareWearColumns,type Interval} from "../src/wear/engine";
import type {HingeWearState} from "../src/wear/hingeClosure";
import {createReducedFoodRun} from "../src/wear/reducedFood";

const module=new WebAssembly.Module(new Uint8Array(readFileSync("src/wear/reducedFood.wasm")));
function fixture():HingeWearState {
  const cap=(min:number,max:number):Interval=>({min,max,initialMin:min,initialMax:max,
    initialMinSlope:[.7,0],initialMaxSlope:[.7,0]});
  const state=prepareWearColumns({originX:200,originZ:0,nx:3,nz:3,spacing:1},
    {columns:Array.from({length:9},(_,i)=>[cap(2+.7*(i%3),12+.7*(i%3))]),openColumns:0},
    {columns:Array.from({length:9},(_,i)=>[cap(-10+.7*(i%3),.7*(i%3))]),openColumns:0},{spacing:1,slidingWear:true},200);
  return {...state,hinge:{distance:200,offset:0,referenceRadius:200,origin:[0,0,0],rearPoint:[200,0,0]}};
}
const settings={stepMm:.1,torqueNm:160,stiffnessNPerMm3:47.2,maxClosureMm:4,
  feedCenter:[201,0,1] as [number,number,number],contactMode:"rigid" as const};

it("does not commit a blocked food attempt or consume its next fresh bundle",()=>{
  const state=fixture(),snapshot=JSON.stringify(state);
  const run=createReducedFoodRun(state,{...settings,food:true,bundleVariation:{enabled:true,seed:17}},module);
  const preview=run.preview(),a=run.step(),b=run.step();
  expect(a.completedBite).toBe(false);
  expect(a.routingLimited).toBe(true);
  expect(a.bite).toBe(0);
  expect(a.state).toBe(state);
  expect(JSON.stringify(state)).toBe(snapshot);
  for(const row of ["upper","lower"] as const)for(const mechanism of ["direct","food"] as const){
    expect(a.volumes[mechanism][row]).toBe(0);
    expect(a.ledger[mechanism][row].every(v=>v===0)).toBe(true);
  }
  expect(b).toEqual(a);
  expect(run.preview()).toEqual(preview);
});

it("commits each completed dry bite once and keeps the input immutable",()=>{
  const state=fixture();
  const control=createReducedFoodRun(state,{...settings,food:false},module).step();
  expect(control.completedBite).toBe(true);
  expect(control.volumes.direct.upper).toBe(0);
  const run=createReducedFoodRun(state,{...settings,food:false,contactMode:"penalty"},module);
  const a=run.step(),firstVolume=a.volumes.direct.upper;
  expect(a.completedBite).toBe(true);
  expect(a.bite).toBe(1);
  expect(a.stopClosureMm).toBeGreaterThan(control.stopClosureMm);
  for(const row of ["upper","lower"] as const){
    expect(a.volumes.direct[row]).toBeGreaterThan(0);
    expect(a.volumes.direct[row]).toBeCloseTo(a.ledger.direct[row].reduce((sum,v)=>sum+v,0),10);
    expect(a.volumes.food[row]).toBe(0);
  }
  const b=run.step();
  expect(b.bite).toBe(2);
  expect(b.volumes.direct.upper).toBeGreaterThanOrEqual(firstVolume);
  expect(b.stopClosureMm).toBeGreaterThanOrEqual(a.stopClosureMm);
  expect(state.removedUpperVolume).toBe(0);
});

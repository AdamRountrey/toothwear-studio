import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {prepareReducedModel,runReducedBite,type ReducedGeometry} from '../src/wear/reducedFoodKernel.mjs';

const module=new WebAssembly.Module(new Uint8Array(readFileSync('src/wear/reducedFood.wasm')));
function fixture():ReducedGeometry {
  const sites=Array.from({length:13},(_,cell)=>{
    const r=200+cell,anchor=cell===0||cell===12;
    return {node:{cell,x:r,z:0,r,metric:r/200,referenceArc:0,cosPlane:1,total:.24,mask:1,
      lo:cell===0?-.8:anchor?-.2:-20,hi:cell===0?-.2:anchor?.4:20,
      upperCos:.8,lowerCos:.6},projectedAreaMm2:1,exitDistanceMm:5};
  });
  return {grid:{nx:13,nz:1},spacing:1,sites,patchColumns:[],feed:{leaves:[{thickness:.24}]},
    referenceRadius:200,initialOpening:0,initialClosureMm:-1,checkThroughMm:.5,
    setup:{torqueNm:1000,stiffnessNPerMm3:47.2},material:{compressionModulusMPa:4,crushYieldMPa:.35,
      crushHardeningMPa:.6,maxPlasticStrain:.72,minimumThicknessFraction:.12,membraneModulusMPa:28,
      tearStrengthMPa:.001,tearEnergyNPerMm:1e-7}};
}
function run(transportMode?:'retained'|'legacy') {
  const geometry=fixture(),coverage:number[]=[];
  const result=runReducedBite(prepareReducedModel(geometry,{connectivity:'neighbor',transportMode},module),
    {stepMm:.01,capture:{maxFrames:200,onFrame:(_,state)=>{
      for(let i=0;i<state.n;i++)coverage.push(state.history[8*i+1]);
    }}});
  return {result,coverage};
}

it('retains all reference material after actual tensile fracture and compression',()=>{
  const {result,coverage}=run();
  expect(result.trace.some(point=>(point.tornBridges??0)>0)).toBe(true);
  expect(coverage.every(value=>value===1)).toBe(true);
  const mass=result.diagnostics.transport;
  expect(mass.mode).toBe('retained');
  expect(mass.initialReferenceVolumeMm3).toBeCloseTo(13*.24,12);
  expect(mass.retainedReferenceVolumeMm3).toBe(mass.initialReferenceVolumeMm3);
  expect(mass.escapedReferenceVolumeMm3).toBe(0);
  expect(mass.massResidualMm3).toBe(0);
  expect(mass.events).toEqual([]);
  expect(result.rows.upper.doseNmm).toBeGreaterThan(0);
  expect(result.rows.lower.doseNmm).toBeGreaterThan(0);
});

it('keeps historical untracked coverage removal explicit and accounts for its lost reference volume',()=>{
  const {result,coverage}=run('legacy'),mass=result.diagnostics.transport;
  expect(coverage.some(value=>value<1)).toBe(true);
  expect(mass.escapedReferenceVolumeMm3).toBeGreaterThan(0);
  expect(mass.retainedReferenceVolumeMm3+mass.escapedReferenceVolumeMm3).toBeCloseTo(13*.24,12);
  expect(Math.abs(mass.massResidualMm3)).toBeLessThan(1e-12);
  expect(mass.escapeModel).toBe('uncertified-coverage-removal');
  expect(mass.movedReferenceVolumeMm3).toBe(0);
});

it('includes inactive food in its reference ledger without asking for an escape distance',()=>{
  const geometry=fixture();
  for(const site of geometry.sites){site.node.lo=-20;site.node.hi=20;site.exitDistanceMm=-1;}
  geometry.exitDistanceAt=()=>{throw Error('Retained material has no escape-distance calculation');};
  const result=runReducedBite(prepareReducedModel(geometry,{connectivity:'neighbor'},module),{stepMm:.1});
  expect(result.diagnostics.transport.initialReferenceVolumeMm3).toBeCloseTo(13*.24,12);
  expect(result.diagnostics.transport.retainedReferenceVolumeMm3).toBeCloseTo(13*.24,12);
  expect(result.diagnostics.transport.massResidualMm3).toBe(0);
});

it('rejects an unknown transport model instead of silently enabling material loss',()=>{
  expect(()=>prepareReducedModel(fixture(),{transportMode:'coherent' as any},module)).toThrow('Unknown food transport');
});

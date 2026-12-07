import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {prepareReducedModel,runReducedBite,type ReducedGeometry} from '../src/wear/reducedFoodKernel.mjs';
const module=new WebAssembly.Module(new Uint8Array(readFileSync('src/wear/reducedFood.wasm')));
function fixture(cu=.8,cl=.6):ReducedGeometry {
  return {grid:{nx:1,nz:1},spacing:1,sites:[{exitDistanceMm:5,projectedAreaMm2:100,
    node:{cell:0,x:200,z:0,r:200,metric:1,referenceArc:0,cosPlane:1,total:.5,mask:1,lo:0,hi:2,upperCos:cu,lowerCos:cl}}],
    patchColumns:[{cell:0,freeGapArc:2,tangentialRate:.8,normalRate:.6,area:100,lever:120}],
    feed:{leaves:[{thickness:.5}]},referenceRadius:200,initialClosureMm:-1,checkThroughMm:3,
    setup:{torqueNm:160,stiffnessNPerMm3:47.2},material:{compressionModulusMPa:4,crushYieldMPa:.35,
      crushHardeningMPa:.6,maxPlasticStrain:.72,minimumThicknessFraction:.12,membraneModulusMPa:28,
      tearStrengthMPa:2,tearEnergyNPerMm:.35}};
}
it.each([[.8,.6],[.1,1],[1,.1],[1,1]])('supports packed retained food at fixed closure without tooth overlap or invented slip (%s,%s)',(cu,cl)=>{
  const result=runReducedBite(prepareReducedModel(fixture(cu,cl),{contactMode:'rigid-retained',connectivity:'neighbor'},module),{stepMm:.05});
  expect(result.diagnostics.stopReason).toBe('food-packing-contact');
  expect(result.stopClosureMm).toBeCloseTo(1.94,8);
  expect(result.diagnostics.atReversal.torqueNm).toBeCloseTo(160,8);
  expect(result.diagnostics.maxToothOverlapMm).toBe(0);
  expect(result.directRecession).toEqual([]);
  expect(result.diagnostics.escapedMm3).toBe(0);
  const loaded=result.trace.findIndex(x=>x.staticFoodContact&&x.phase==='closing');
  expect(loaded).toBeGreaterThan(0);
  expect(result.trace[loaded].closureMm).toBe(result.trace[loaded-1].closureMm);
  expect(result.trace[loaded].upperDoseNmm+result.trace[loaded].lowerDoseNmm).toBe(0);
  expect(result.diagnostics.foodPackingContact!.torqueResidualNm).toBeCloseTo(0,9);
  expect(Math.abs(result.diagnostics.localEnergy.residualNmm)).toBeLessThan(1e-8);
  expect(result.diagnostics.localEnergy.maxEquilibriumResidualN).toBeLessThan(1e-8);
  expect(result.trace.at(-1)!.closureMm).toBe(-1);
});
it('keeps residual constraint pressure available for the loaded preview and unloads it before jaw motion',()=>{
  const captured:{phase:string;staticFood:boolean;p:number;q:number}[]=[];
  runReducedBite(prepareReducedModel(fixture(),{contactMode:'rigid-retained',connectivity:'neighbor'},module),{stepMm:.05,
    capture:{maxFrames:400,onFrame:(point,state)=>captured.push({phase:point.phase,staticFood:!!point.staticFoodContact,
      p:state.foodConstraintPressures![0],q:point.closureMm})}});
  const load=captured.find(x=>x.staticFood&&x.phase==='closing')!;
  const unload=captured.find(x=>x.staticFood&&x.phase==='opening')!;
  expect(load.p).toBeGreaterThan(0);expect(unload.p).toBe(0);expect(unload.q).toBe(load.q);
});
it('reports the exact residual moment without turning a higher static force into extra abrasion or outflow',()=>{
  function run(torqueNm:number){const geometry=fixture();geometry.setup.torqueNm=torqueNm;
    return runReducedBite(prepareReducedModel(geometry,{contactMode:'rigid-retained',connectivity:'neighbor'},module),{stepMm:.05});}
  const a=run(160),b=run(320);
  for(const result of [a,b]){
    const constraint=result.diagnostics.foodPackingContact!;
    const moment=constraint.reactions.reduce((total,c)=>total+c.projectedPressureMPa*c.projectedAreaMm2*c.leverMm/1000,0);
    expect(moment).toBeCloseTo(constraint.torqueNm,9);
    expect(result.diagnostics.escapedMm3).toBe(0);
  }
  expect(b.stopClosureMm).toBe(a.stopClosureMm);
  expect(b.rows.upper.doseNmm).toBe(a.rows.upper.doseNmm);
  expect(b.rows.lower.doseNmm).toBe(a.rows.lower.doseNmm);
  expect(b.diagnostics.localEnergy).toEqual(a.diagnostics.localEnergy);
  expect(b.diagnostics.foodPackingContact!.peakProjectedPressureMPa).toBeGreaterThan(a.diagnostics.foodPackingContact!.peakProjectedPressureMPa);
});

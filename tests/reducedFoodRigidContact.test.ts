import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {prepareReducedModel,runReducedBite,type ReducedGeometry} from '../src/wear/reducedFoodKernel.mjs';

const module=new WebAssembly.Module(new Uint8Array(readFileSync('src/wear/reducedFood.wasm')));

function dryGeometry():ReducedGeometry {
  return {grid:{nx:3,nz:1},spacing:1,sites:[],patchColumns:[
    {cell:0,freeGapArc:1,tangentialRate:0,normalRate:1,area:1,lever:200},
  ],feed:{leaves:[{thickness:.5}]},referenceRadius:200,initialClosureMm:-1,checkThroughMm:3,
    setup:{torqueNm:160,stiffnessNPerMm3:47.2},material:{compressionModulusMPa:4,crushYieldMPa:.35,
      crushHardeningMPa:.6,maxPlasticStrain:.72,minimumThicknessFraction:.12,
      membraneModulusMPa:28,tearStrengthMPa:2,tearEnergyNPerMm:.35}};
}
function foodGeometry():ReducedGeometry {
  const geometry=dryGeometry();
  geometry.grid.nx=1;
  geometry.patchColumns=[{cell:0,freeGapArc:2,tangentialRate:.8,normalRate:.6,area:100,lever:120}];
  geometry.sites=[{exitDistanceMm:5,projectedAreaMm2:100,node:{cell:0,x:200,z:0,r:200,metric:1,
    referenceArc:0,cosPlane:1,total:.5,mask:1,lo:0,hi:2,upperCos:.8,lowerCos:.6}}];
  return geometry;
}
function solve(geometry:ReducedGeometry,stepMm=.1) {
  return runReducedBite(prepareReducedModel(geometry,{connectivity:'neighbor',contactMode:'rigid'},module),{stepMm});
}
function phaseDirectWork(result:ReturnType<typeof solve>,phase:'closing'|'opening') {
  let work=0;
  for(let i=1;i<result.trace.length;i++){
    const a=result.trace[i-1],b=result.trace[i];
    if(a.phase!==phase||b.phase!==phase)continue;
    work+=.5*(a.directTorqueNm+b.directTorqueNm)*1000*(b.closureMm-a.closureMm)/200;
  }
  return work;
}

it('supports the hinge torque at a single rigid contact with no penetration or invented sliding wear',()=>{
  const result=solve(dryGeometry()),reversal=result.diagnostics.atReversal;
  expect(result.diagnostics.stopReason).toBe('rigid-contact');
  expect(result.stopClosureMm).toBeCloseTo(1,10);
  expect(reversal.torqueNm).toBeCloseTo(160,10);
  expect(reversal.directN).toBeCloseTo(800,10);
  expect(result.diagnostics.maxToothOverlapMm).toBeLessThanOrEqual(1e-9);
  expect(result.trace.every(point=>point.closureMm<=1+1e-9)).toBe(true);
  expect(result.trace.at(-1)!.closureMm).toBe(-1);
  expect(result.directRecession).toEqual([]);
  expect(result.rows.upper.doseNmm+result.rows.lower.doseNmm).toBe(0);
  const reaction=result.diagnostics.rigidContact!;
  expect(reaction.contactCount).toBe(1);
  expect(reaction.reactionN).toBeCloseTo(800,10);
  expect(reaction.torqueNm).toBeCloseTo(160,10);
  expect(reaction.torqueResidualNm).toBeCloseTo(0,10);
  expect(reaction.reactions).toEqual([{cell:0,forceN:800,areaMm2:1,leverMm:200}]);
});

it('loads and unloads a static rigid contact at fixed closure, without smearing its work across jaw steps',()=>{
  const result=solve(dryGeometry());
  const loaded=result.trace.findIndex(point=>point.staticContact&&point.directN>0);
  expect(loaded).toBeGreaterThan(0);
  expect(result.trace[loaded-1].closureMm).toBeCloseTo(result.trace[loaded].closureMm,12);
  expect(result.trace[loaded-1].directN).toBe(0);
  expect(phaseDirectWork(result,'closing')).toBeCloseTo(0,12);
  expect(phaseDirectWork(result,'opening')).toBeCloseTo(0,12);
  expect(result.trace.filter(point=>point.phase==='opening').every(point=>point.directN===0)).toBe(true);
});

it('shares simultaneous rigid contact load by the declared area-weighted compatibility rule',()=>{
  const geometry=dryGeometry();
  geometry.patchColumns=[
    {cell:0,freeGapArc:1,tangentialRate:.8,normalRate:.6,area:1,lever:120},
    {cell:1,freeGapArc:1,tangentialRate:1.2,normalRate:.9,area:3,lever:180},
    {cell:2,freeGapArc:1.1,tangentialRate:0,normalRate:1,area:10,lever:200},
  ];
  const result=solve(geometry),reaction=result.diagnostics.rigidContact!;
  expect(reaction.contactCount).toBe(2);
  expect(reaction.activeAreaMm2).toBe(4);
  const denominator=1*120**2+3*180**2;
  const expected=[160000*120/denominator,160000*3*180/denominator];
  let moment=0;
  for(let i=0;i<reaction.reactions.length;i++){
    const r=reaction.reactions[i];
    expect(r.cell).toBe(i);
    expect(r.forceN).toBeCloseTo(expected[i],10);
    expect(r.forceN).toBeGreaterThanOrEqual(0);
    moment+=r.forceN*r.leverMm;
  }
  expect(moment/1000).toBeCloseTo(160,10);
  expect(reaction.peakPressureMPa).toBeCloseTo(Math.max(expected[0],expected[1]/3),10);
  expect(result.directRecession).toEqual([]);
});

it('changes the static reaction with torque without changing rigid closure, food-free wear, or depending on penalty stiffness',()=>{
  for(const torque of [16,160,1600])for(const stiffness of [1,47.2,1e6]){
    const geometry=dryGeometry();
    geometry.setup.torqueNm=torque;geometry.setup.stiffnessNPerMm3=stiffness;
    const prepared=prepareReducedModel(geometry,{contactMode:'rigid',connectivity:'neighbor'},module);
    const first=runReducedBite(prepared,{stepMm:.1}),second=runReducedBite(prepared,{stepMm:.1});
    expect(second).toEqual(first);
    expect(first.stopClosureMm).toBeCloseTo(1,10);
    expect(first.diagnostics.atReversal.directN).toBeCloseTo(torque*5,10);
    expect(first.directRecession).toEqual([]);
    expect(first.diagnostics.localEnergy.contactWorkNmm).toBe(0);
  }
});

it('reverses under food resistance before hard contact when food alone reaches the target',()=>{
  const geometry=foodGeometry();geometry.setup.torqueNm=1;
  const result=solve(geometry),reversal=result.diagnostics.atReversal;
  expect(result.diagnostics.stopReason).toBe('torque-limit');
  expect(result.stopClosureMm).toBeLessThan(1.94);
  expect(reversal.torqueNm).toBeCloseTo(1,4);
  expect(reversal.directN).toBe(0);
  expect(reversal.upperFoodN).toBeGreaterThan(0);
  expect(reversal.lowerFoodN).toBeGreaterThan(0);
  expect(result.directRecession).toEqual([]);
  expect(result.diagnostics.maxToothOverlapMm).toBe(0);
});

it('reports retained-food packing before tooth contact without inventing an arbitrarily strong residue reaction',()=>{
  const geometry=foodGeometry();geometry.setup.torqueNm=1000;
  const result=solve(geometry),reversal=result.diagnostics.atReversal;
  expect(result.diagnostics.stopReason).toBe('food-packing-limit');
  expect(result.stopClosureMm).toBeCloseTo(1.94,7);
  expect(result.stopClosureMm).toBeLessThan(2);
  expect(reversal.torqueNm).toBeLessThan(1000);
  expect(reversal.directN).toBe(0);
  expect(reversal.upperFoodN).toBeGreaterThan(0);
  expect(reversal.lowerFoodN).toBeGreaterThan(0);
  expect(result.rows.upper.doseNmm).toBeGreaterThan(0);
  expect(result.rows.lower.doseNmm).toBeGreaterThan(0);
  expect(result.directRecession).toEqual([]);
  expect(result.diagnostics.escapedMm3).toBe(0);
  expect(result.diagnostics.maxToothOverlapMm).toBe(0);
  expect(result.trace.every(point=>Number.isFinite(point.torqueNm))).toBe(true);
  expect(result.trace.at(-1)!.closureMm).toBe(-1);
});

it('keeps rigid food forces independent of the old tooth support stiffness and converges under jaw-step refinement',()=>{
  const geometry=foodGeometry();geometry.setup.torqueNm=1000;
  const coarse=solve(geometry,.1),fine=solve(geometry,.025);
  geometry.setup.stiffnessNPerMm3=1e6;
  expect(solve(geometry,.025)).toEqual(fine);
  expect(coarse.stopClosureMm).toBeCloseTo(fine.stopClosureMm,10);
  for(const row of ['upper','lower'] as const){
    expect(Math.abs(coarse.rows[row].doseNmm-fine.rows[row].doseNmm)).toBeLessThan(fine.rows[row].doseNmm*.02);
  }
  for(const result of [coarse,fine]){
    const energy=result.diagnostics.localEnergy;
    expect(Math.abs(energy.residualNmm)).toBeLessThan(1e-8);
    expect(energy.maxEquilibriumResidualN).toBeLessThan(1e-7);
  }
});

it('stops a steep asymmetric food patch before either solved food half passes through a rigid cap',()=>{
  const geometry=foodGeometry();geometry.setup.torqueNm=1000;
  geometry.sites[0].node.upperCos=.1;geometry.sites[0].node.lowerCos=1;
  let largestCompression=-Infinity,minimumCoverage=1,maximumDamage=0;
  const result=runReducedBite(prepareReducedModel(geometry,
    {contactMode:'rigid',connectivity:'neighbor',friction:.25},module),{
    stepMm:.1,capture:{maxFrames:200,onFrame:(_point,state)=>{
      largestCompression=Math.max(largestCompression,state.localState![0],state.localState![1]);
      minimumCoverage=Math.min(minimumCoverage,state.history[1]);
      maximumDamage=Math.max(maximumDamage,...state.damage.slice(0,state.n));
    }}});
  expect(result.diagnostics.stopReason).toBe('food-partition-limit');
  expect(result.stopClosureMm).toBeGreaterThan(1.5);
  expect(result.stopClosureMm).toBeLessThan(1.94);
  expect(largestCompression).toBeLessThanOrEqual(.25);
  expect(largestCompression).toBeGreaterThan(.24999);
  expect(minimumCoverage).toBe(1);
  expect(maximumDamage).toBe(0);
  expect(result.diagnostics.escapedMm3).toBe(0);
  expect(result.diagnostics.atReversal.torqueNm).toBeLessThan(1000);
  expect(result.diagnostics.atReversal.directN).toBe(0);
  expect(result.trace.at(-1)!.closureMm).toBe(-1);
  expect(result.diagnostics.maxToothOverlapMm).toBe(0);
});

import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {prepareReducedModel,runReducedBite,type ReducedGeometry} from '../src/wear/reducedFoodKernel.mjs';
const module=new WebAssembly.Module(new Uint8Array(readFileSync('src/wear/reducedFood.wasm')));
function fixture(cu=1,cl=1):ReducedGeometry {
  return {grid:{nx:1,nz:1},spacing:1,sites:[{node:{cell:0,x:200,z:0,r:200,metric:1,referenceArc:0,cosPlane:1,
    total:.24,mask:1,lo:0,hi:1,upperCos:cu,lowerCos:cl},projectedAreaMm2:1,exitDistanceMm:-1}],
    patchColumns:[{cell:0,freeGapArc:1,tangentialRate:.25,normalRate:1,area:1,lever:200}],
    feed:{leaves:[{thickness:.24}]},referenceRadius:200,initialOpening:0,initialClosureMm:0,checkThroughMm:1.5,
    setup:{stiffnessNPerMm3:47.2,torqueNm:1000},material:{compressionModulusMPa:4,crushYieldMPa:.35,
      crushHardeningMPa:.6,maxPlasticStrain:.72,minimumThicknessFraction:.12,membraneModulusMPa:28,
      tearStrengthMPa:2,tearEnergyNPerMm:.35,effectiveReleaseWorkMPa:.08}};
}
function run(geometry=fixture(),stepMm=.1,friction=.25){
  return runReducedBite(prepareReducedModel(geometry,{foodLaw:'effective',connectivity:'neighbor',friction},module),{stepMm});
}
it('completes local support release before tooth contact and preserves direct wear',()=>{
  const result=run(),effective=result.diagnostics.effectiveFood!;
  expect(result.diagnostics.stopReason).toBe('geometry-range');
  expect(effective.releasedEquivalentReferenceVolumeMm3).toBeCloseTo(.24,12);
  expect(result.diagnostics.escapedMm3).toBe(0);
  expect(result.directRecession[0].gapRecessionArc).toBeGreaterThan(0);
  expect(result.rows.upper.doseNmm).toBe(0);
  expect(result.rows.lower.doseNmm).toBe(0);
  expect(effective.contactReleaseWorkNmm).toBeCloseTo(.24*.08,3);
  expect(Math.abs(effective.balanceResidualNmm)).toBeLessThan(1e-12);
  expect(result.diagnostics.bridgeEnergy.extensionWorkNmm).toBe(0);
});
it.each([[.8,.6],[.2,.9],[.9,.2]])('balances both food halves and accounts for loading/release work at unequal slopes %s/%s',(cu,cl)=>{
  const result=run(fixture(cu,cl)),energy=result.diagnostics.localEnergy;
  expect(energy.maxEquilibriumResidualN).toBeLessThan(1e-8);
  expect(Math.abs(energy.residualNmm)).toBeLessThan(1e-10);
  expect(energy.frictionNmm).toBeGreaterThan(0);
  expect(energy.releasedNmm).toBeGreaterThan(0);
  expect(result.rows.upper.doseNmm).toBeGreaterThanOrEqual(0);
  expect(result.rows.lower.doseNmm).toBeGreaterThanOrEqual(0);
  expect(result.rows.upper.doseNmm+result.rows.lower.doseNmm).toBeGreaterThan(0);
  expect(energy.frictionNmm).toBeCloseTo(.25*(result.rows.upper.doseNmm+result.rows.lower.doseNmm),9);
});
it('unloads a partially damaged contact without healing or losing unrecorded energy',()=>{
  const geometry=fixture(.8,.6);geometry.checkThroughMm=.81;
  const result=run(geometry,.005),energy=result.diagnostics.localEnergy;
  expect(result.diagnostics.effectiveFood!.releasedEquivalentReferenceVolumeMm3).toBeGreaterThan(0);
  expect(result.diagnostics.effectiveFood!.releasedEquivalentReferenceVolumeMm3).toBeLessThan(.24);
  expect(Math.abs(energy.residualNmm)).toBeLessThan(1e-10);
  expect(energy.storedNmm).toBeLessThan(1e-12);
  expect(energy.releasedNmm).toBeGreaterThan(0);
  expect(result.trace.at(-1)!.maxDamage).toBe(result.diagnostics.atReversal.maxDamage);
});
it('removes steep-face self-locking forces only after geometric separation, with explicit relaxation energy',()=>{
  const geometry=fixture(.04,.9);geometry.checkThroughMm=.8;
  const result=run(geometry,.005),last=result.trace.at(-1)!,effective=result.diagnostics.effectiveFood!;
  expect(last.upperFoodN).toBe(0);
  expect(last.lowerFoodN).toBe(0);
  expect(effective.storedNmm).toBe(0);
  expect(effective.separationRelaxationWorkNmm).toBeGreaterThan(0);
  expect(Math.abs(effective.contactWorkNmm-effective.contactReleaseWorkNmm-effective.separationRelaxationWorkNmm-effective.frictionWorkNmm)).toBeLessThan(1e-10);
  expect(result.diagnostics.localEnergy.frictionNmm).toBeCloseTo(.25*(result.rows.upper.doseNmm+result.rows.lower.doseNmm),9);
});
it('does not skip a food-force peak when a coarse step ends after release',()=>{
  const geometry=fixture();geometry.setup.torqueNm=.06;geometry.patchColumns=[];
  const result=run(geometry,.4,0);
  expect(result.diagnostics.stopReason).toBe('torque-limit');
  expect(result.diagnostics.atReversal.torqueNm).toBeCloseTo(.06,6);
  expect(result.stopClosureMm).toBeLessThan(.76+.24*.35/4);
});
it('retains the total full-release work density across thickness and grid spacing',()=>{
  for(const t of [.12,.24,.72])for(const spacing of [.25,1])for(const stepMm of [.1,.005])for(const Wv of [.04,.08,.16]){
    const geometry=fixture();geometry.sites[0].node.total=t;geometry.feed.leaves[0].thickness=t;geometry.spacing=spacing;
    geometry.material.effectiveReleaseWorkMPa=Wv;
    const result=run(geometry,stepMm,0),work=result.diagnostics.effectiveFood!.contactReleaseWorkNmm;
    expect(Math.abs(work/(t*Wv)-1)).toBeLessThan(.003);
  }
});
it('rejects an envelope that cannot release within the physical contact stroke',()=>{
  const geometry=fixture();geometry.material.effectiveReleaseWorkMPa=.3;
  expect(()=>run(geometry)).toThrow('release support before');
});

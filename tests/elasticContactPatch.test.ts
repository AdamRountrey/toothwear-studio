import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
import {prepareElasticContact,solveElasticContact,reducedElasticModulus,type ElasticContactInput} from '../src/wear/elasticContactPatch.mjs';
const module=new WebAssembly.Module(new Uint8Array(readFileSync('src/wear/elasticContact.wasm')));
const E=reducedElasticModulus(80000,.3,80000,.3),R=6.35,load=100;
// Independent Hertz benchmark: a=(3FR/4E*)^(1/3), delta=a^2/R,
// p0=3F/(2*pi*a^2). E* already contains both deformable bodies.
// NIST reference: https://tsapps.nist.gov/publication/get_pdf.cfm?pub_id=854174
const hertzRadius=Math.cbrt(3*load*R/(4*E));
const hertzApproach=hertzRadius*hertzRadius/R;
const hertzPressure=3*load/(2*Math.PI*hertzRadius*hertzRadius);
function sphere(h:number,extent=.315):ElasticContactInput{
  const xMm:number[]=[],zMm:number[]=[],gapsMm:number[]=[];
  const half=Math.floor(extent/h);
  for(let iz=-half;iz<=half;iz++)for(let ix=-half;ix<=half;ix++){
    const x=ix*h,z=iz*h;xMm.push(x);zMm.push(z);gapsMm.push((x*x+z*z)/(2*R));
  }
  return {xMm,zMm,gapsMm,spacingMm:h,reducedModulusMPa:E};
}
describe('coupled elastic square-cell contact',()=>{
  it('uses both elastic bodies once in the reduced modulus',()=>{
    expect(E).toBeCloseTo(43956.043956,5);
    expect(()=>reducedElasticModulus(80000,.5,80000,.3)).toThrow();
  });
  it('matches sphere-flat Hertz approach and pressure with a finite convergent patch',()=>{
    const coarse=solveElasticContact({...sphere(.03),forceN:load},module);
    const fine=solveElasticContact({...sphere(.015),forceN:load},module);
    for(const result of [coarse,fine]){
      expect(result.converged).toBe(true);
      expect(Math.abs(result.forceResidualN)).toBeLessThan(1e-9);
      expect(result.complementarityMm).toBeLessThan(2e-8);
      expect(Math.min(...result.forcesN)).toBeGreaterThanOrEqual(-1e-12);
      expect(Math.abs(result.approachMm/hertzApproach-1)).toBeLessThan(.025);
      expect(Math.abs(result.maxPressureMPa/hertzPressure-1)).toBeLessThan(.025);
      expect(Math.abs(Math.sqrt(result.contactAreaMm2/Math.PI)/hertzRadius-1)).toBeLessThan(.08);
      expect(Math.abs(result.strainEnergyNmm/(.4*load*hertzApproach)-1)).toBeLessThan(.025);
      expect(result.boundaryLoadedCells).toBe(0);
    }
    expect(Math.abs(fine.approachMm-hertzApproach)).toBeLessThan(Math.abs(coarse.approachMm-hertzApproach));
    expect(fine.contactCount).toBeGreaterThan(coarse.contactCount*3);
    expect(Math.abs(fine.maxPressureMPa/coarse.maxPressureMPa-1)).toBeLessThan(.03);
  });
  it('reuses the influence operator across loads and follows Hertz load scaling',()=>{
    const prepared=prepareElasticContact(sphere(.02,.4),module);
    const low=prepared.solve(50),high=prepared.solve(200);
    expect(low.converged&&high.converged).toBe(true);
    expect(Math.abs(high.approachMm/low.approachMm/Math.pow(4,2/3)-1)).toBeLessThan(.02);
    expect(Math.abs(high.maxPressureMPa/low.maxPressureMPa/Math.cbrt(4)-1)).toBeLessThan(.03);
    expect(high.contactAreaMm2).toBeGreaterThan(low.contactAreaMm2*2);
  });
  it('preserves a gap datum shift without altering pressure or deformation',()=>{
    const input=sphere(.04),a=solveElasticContact({...input,forceN:load},module);
    const b=solveElasticContact({...input,gapsMm:Array.from(input.gapsMm,g=>g-3.5),forceN:load},module);
    expect(b.approachMm-a.approachMm).toBeCloseTo(-3.5,10);
    for(let i=0;i<a.forcesN.length;i++)expect(b.forcesN[i]).toBeCloseTo(a.forcesN[i],8);
  });
  it('excludes absent material, reports nonconvergence, and enforces workspace bounds',()=>{
    const input=sphere(.03),gaps=Array.from(input.gapsMm);gaps[0]=Infinity;
    const result=solveElasticContact({...input,gapsMm:gaps,forceN:load,maxIterations:1},module);
    expect(result.converged).toBe(false);
    expect(result.forcesN[0]).toBe(0);
    expect(Number.isNaN(result.displacementsMm[0])).toBe(true);
    expect(()=>prepareElasticContact(sphere(.005),module)).toThrow(/2048/);
    expect(()=>prepareElasticContact({...input,xMm:Array.from(input.xMm,()=>0),zMm:Array.from(input.zMm,()=>0)},module)).toThrow(/Duplicate/);
  });
  it('couples separated cells elastically instead of treating them as independent support springs',()=>{
    const input={xMm:[0,.1,.2],zMm:[0,0,0],gapsMm:[0,0,1],spacingMm:.1,reducedModulusMPa:E};
    const result=solveElasticContact({...input,forceN:20},module);
    expect(result.converged).toBe(true);
    expect(result.forcesN[0]).toBeCloseTo(10,10);
    expect(result.forcesN[1]).toBeCloseTo(10,10);
    expect(result.forcesN[2]).toBe(0);
    // A separated unloaded cell still moves from its neighbors' force.
    expect(result.displacementsMm[2]).toBeGreaterThan(0);
    expect(result.clearanceMm[2]).toBeGreaterThan(.9);
    expect(result.boundaryLoadFraction).toBeCloseTo(1,12);
    const self=4*Math.log(1+Math.SQRT2)/(Math.PI*E*.1);
    expect(result.displacementsMm[0]).toBeGreaterThan(10*self);
  });
});

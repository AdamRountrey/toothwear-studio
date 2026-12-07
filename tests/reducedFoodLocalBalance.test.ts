import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
import {prepareReducedModel,runReducedBite,type ReducedGeometry} from '../src/wear/reducedFoodKernel.mjs';

const module=new WebAssembly.Module(new Uint8Array(readFileSync('src/wear/reducedFood.wasm')));
const referenceRadius=200;

/** A complete elastic compression cycle: no bridges, direct contact, damage,
 * escape, or retained final elastic energy can account for missing jaw work. */
function column(upperCos:number,lowerCos:number):ReducedGeometry {
  return {
    grid:{nx:1,nz:1},spacing:1,referenceRadius,initialOpening:0,
    initialClosureMm:-.01,checkThroughMm:.05,
    sites:[{node:{cell:0,x:referenceRadius,z:0,r:referenceRadius,metric:1,
      referenceArc:0,cosPlane:1,total:.72,mask:7,lo:0,hi:.72,upperCos,lowerCos},
      projectedAreaMm2:1,exitDistanceMm:5}],
    patchColumns:[],feed:{leaves:[{thickness:.24}]},
    setup:{torqueNm:1000,stiffnessNPerMm3:47.2},
    material:{compressionModulusMPa:4,crushYieldMPa:.35,crushHardeningMPa:.6,
      maxPlasticStrain:.72,minimumThicknessFraction:.12,membraneModulusMPa:28,
      tearStrengthMPa:2,tearEnergyNPerMm:.35},
  };
}

function cycle(upperCos:number,lowerCos:number,stepMm:number,friction=.25,
  configure?:(geometry:ReducedGeometry)=>void,captureState=false) {
  const geometry=column(upperCos,lowerCos);
  configure?.(geometry);
  let finalLocalState:Float64Array|undefined;
  const result=runReducedBite(prepareReducedModel(geometry,{connectivity:'neighbor',friction},module),{
    stepMm,capture:captureState?{maxFrames:8,onFrame:(_point,state)=>{finalLocalState=state.localState?.slice();}}:undefined,
  });
  let workNmm=0,closingWorkNmm=0;
  for(let i=1;i<result.trace.length;i++) {
    const before=result.trace[i-1],after=result.trace[i];
    // q is reference arc length, whereas the reported generalized load is N m.
    const work=(before.torqueNm+after.torqueNm)*.5*1000/referenceRadius*
      (after.closureMm-before.closureMm);
    workNmm+=work;
    if(after.phase==='closing')closingWorkNmm+=work;
  }
  const frictionNmm=friction*(result.rows.upper.doseNmm+result.rows.lower.doseNmm);
  const residualNmm=workNmm-frictionNmm;
  return {result,workNmm,closingWorkNmm,frictionNmm,residualNmm,finalLocalState};
}

function expectUnloadedCycle(run:ReturnType<typeof cycle>,maxClosure=.05) {
  expect(run.result.stopClosureMm).toBeCloseTo(maxClosure,12);
  expect(run.result.trace.at(-1)!.closureMm).toBeCloseTo(-.01,12);
  expect(run.result.trace.at(-1)!.upperFoodN).toBe(0);
  expect(run.result.trace.at(-1)!.lowerFoodN).toBe(0);
  expect(run.result.directRecession).toEqual([]);
  expect(run.result.diagnostics.escapedMm3).toBe(0);
}

describe('local food contact work balance',()=>{
  it.each([[.6,1],[1,.6],[.8,.6]])(
    'supplies the frictional loss from jaw work with upper/lower cosines %s/%s',
    (upperCos,lowerCos)=>{
      const coarse=cycle(upperCos,lowerCos,.001);
      const fine=cycle(upperCos,lowerCos,.0001);
      expectUnloadedCycle(fine);
      expect(fine.frictionNmm).toBeGreaterThan(0);
      expect(fine.workNmm).toBeGreaterThan(0);
      // This is an independent external-work integral, not the solver's own
      // energy residual. Finite jaw increments permit quadrature error only.
      expect(Math.abs(fine.residualNmm)).toBeLessThan(fine.frictionNmm*.005);
      expect(Math.abs(fine.residualNmm)).toBeLessThan(Math.abs(coarse.residualNmm)*.6+1e-11);
    },
  );

  it('preserves total work and swaps row loading and wear exposure when the faces are exchanged',()=>{
    const upperSloped=cycle(.6,1,.0001),lowerSloped=cycle(1,.6,.0001);
    expect(upperSloped.workNmm).toBeCloseTo(lowerSloped.workNmm,10);
    expect(upperSloped.result.rows.upper.doseNmm).toBeCloseTo(lowerSloped.result.rows.lower.doseNmm,10);
    expect(upperSloped.result.rows.lower.doseNmm).toBeCloseTo(lowerSloped.result.rows.upper.doseNmm,10);
    const u=upperSloped.result.diagnostics.atReversal,l=lowerSloped.result.diagnostics.atReversal;
    expect(u.upperFoodN).toBeCloseTo(l.lowerFoodN,10);
    expect(u.lowerFoodN).toBeCloseTo(l.upperFoodN,10);
  });

  it('has reversible compression and no sliding exposure between flat faces',()=>{
    const run=cycle(1,1,.001);
    expectUnloadedCycle(run);
    expect(run.closingWorkNmm).toBeGreaterThan(0);
    expect(run.workNmm).toBeCloseTo(0,12);
    expect(run.result.rows.upper.doseNmm).toBe(0);
    expect(run.result.rows.lower.doseNmm).toBe(0);
    for(const point of run.result.trace)expect(point.upperFoodN).toBe(point.lowerFoodN);
  });

  it('recovers elastic work when friction is zero',()=>{
    const run=cycle(.8,.6,.0001,0);
    expectUnloadedCycle(run);
    expect(run.closingWorkNmm).toBeGreaterThan(0);
    expect(run.frictionNmm).toBe(0);
    expect(run.workNmm).toBeCloseTo(0,10);
  });

  it('recovers normal and shear elastic work when both interfaces remain stuck',()=>{
    const run=cycle(.8,.8,.0001,10);
    expectUnloadedCycle(run);
    expect(run.closingWorkNmm).toBeGreaterThan(0);
    expect(run.result.rows.upper.doseNmm+run.result.rows.lower.doseNmm).toBeLessThan(1e-10);
    expect(run.workNmm).toBeCloseTo(0,10);
  });

  it.each([[1,1],[.8,.6]])(
    'balances an irreversible crush cycle including retained hardening energy at cosines %s/%s',
    (upperCos,lowerCos)=>{
      const settings=(g:ReducedGeometry)=>{g.checkThroughMm=.3;};
      const coarse=cycle(upperCos,lowerCos,.002,.25,settings);
      const fine=cycle(upperCos,lowerCos,.0001,.25,settings);
      expectUnloadedCycle(fine,.3);
      const energy=fine.result.diagnostics.localEnergy;
      expect(energy.plasticNmm).toBeGreaterThan(0);
      // Isotropic hardening stores energy even after the contact unloads.
      expect(energy.storedNmm).toBeGreaterThan(0);
      expect(energy.geometryWorkNmm).toBe(0);
      expect(energy.frictionNmm).toBeCloseTo(fine.frictionNmm,10);
      const sinks=energy.plasticNmm+fine.frictionNmm+energy.releasedNmm+energy.storedNmm;
      const residual=Math.abs(fine.workNmm-sinks);
      expect(residual,JSON.stringify({work:fine.workNmm,sinks,energy})).toBeLessThan(sinks*.005);
      const coarseEnergy=coarse.result.diagnostics.localEnergy;
      const coarseSinks=coarseEnergy.plasticNmm+coarse.frictionNmm+
        coarseEnergy.releasedNmm+coarseEnergy.storedNmm;
      expect(residual).toBeLessThan(Math.abs(coarse.workNmm-coarseSinks)*.6+1e-10);
      expect(energy.maxEquilibriumResidualN).toBeLessThan(1e-8);
    },
  );

  it('adds reversible densification resistance without hiding elastic work in crushing',()=>{
    const configure=(minimumThicknessFraction:number)=>(g:ReducedGeometry)=>{
      g.checkThroughMm=.68;
      g.material.crushYieldMPa=100; // Isolate the elastic densification branch.
      g.material.minimumThicknessFraction=minimumThicknessFraction;
    };
    const dense=cycle(1,1,.0001,.25,configure(.12));
    const unengaged=cycle(1,1,.0001,.25,configure(.01));
    for(const run of [dense,unengaged]) {
      expectUnloadedCycle(run,.68);
      const energy=run.result.diagnostics.localEnergy;
      expect(energy.plasticNmm).toBe(0);
      expect(energy.frictionNmm).toBe(0);
      expect(energy.storedNmm).toBeCloseTo(0,11);
      expect(energy.releasedNmm).toBeCloseTo(0,11);
      expect(run.workNmm).toBeCloseTo(0,9);
    }
    expect(dense.result.diagnostics.atReversal.upperFoodN)
      .toBeGreaterThan(unengaged.result.diagnostics.atReversal.upperFoodN);
    // Unit area and flat faces: the two half-supports are in series, so the
    // extra common force is k_pair times compression beyond residual thickness.
    const extraForce=47.2*(.68-(1-.12)*.72);
    expect(dense.result.diagnostics.atReversal.upperFoodN-
      unengaged.result.diagnostics.atReversal.upperFoodN).toBeCloseTo(extraForce,10);
    expect(dense.closingWorkNmm).toBeGreaterThan(unengaged.closingWorkNmm);
  });

  it.each([[.1,1,.25],[.6,1,2]])(
    'keeps the local equilibrium finite and balanced at upper/lower cosines %s/%s and friction %s',
    (upperCos,lowerCos,friction)=>{
      const run=cycle(upperCos,lowerCos,.0001,friction);
      expect(run.result.stopClosureMm).toBeCloseTo(.05,12);
      expect(run.result.trace.at(-1)!.closureMm).toBeCloseTo(-.01,12);
      expect(run.result.directRecession).toEqual([]);
      expect(run.result.diagnostics.escapedMm3).toBe(0);
      for(const point of run.result.trace) {
        expect(Number.isFinite(point.upperFoodN)).toBe(true);
        expect(Number.isFinite(point.lowerFoodN)).toBe(true);
        expect(Number.isFinite(point.torqueNm)).toBe(true);
        expect(point.upperFoodN).toBeGreaterThanOrEqual(0);
        expect(point.lowerFoodN).toBeGreaterThanOrEqual(0);
        // A steep, axially confined patch can remain stuck against the upper
        // face after the lower detaches. It may retain internal elastic energy,
        // but cannot exert resisting torque on the disconnected lower jaw.
        if(point.lowerFoodN<1e-12)expect(point.torqueNm).toBeCloseTo(0,10);
      }
      const energy=run.result.diagnostics.localEnergy;
      const detail=JSON.stringify({upperCos,lowerCos,friction,energy});
      expect(Object.values(energy).every(Number.isFinite),detail).toBe(true);
      expect(energy.maxEquilibriumResidualN,detail).toBeLessThan(1e-8);
      // Exact active-set enumeration is a legitimate fallback. What matters
      // is the accepted equilibrium residual and independently supplied work.
      const sinks=energy.plasticNmm+energy.frictionNmm+energy.releasedNmm+energy.storedNmm;
      expect(Math.abs(run.workNmm-sinks),detail).toBeLessThan(Math.max(1e-9,sinks*.01));
      if(upperCos===.1&&lowerCos===1&&friction===.25) {
        const last=run.result.trace.at(-1)!;
        expect(last.upperFoodN).toBeGreaterThan(0);
        expect(last.lowerFoodN).toBe(0);
        expect(last.torqueNm).toBeCloseTo(0,12);
        expect(energy.storedNmm).toBeGreaterThan(0);
      }
    },
  );

  it('accounts for coarse-step crush and densification work from the final material state and row slip doses',()=>{
    for(const stepMm of [.1,.05]) {
      const run=cycle(.8,.6,stepMm,.25,g=>{g.checkThroughMm=.68;},true);
      expectUnloadedCycle(run,.68);
      expect(run.finalLocalState).toBeDefined();
      const [, ,pUpper,pLower]=run.finalLocalState!;
      // Independent constitutive accounting at full opening: both elastic
      // contact springs are unloaded; only isotropic hardening remains stored.
      // Unit projected area, yield .35 MPa, hardening .6 MPa, total depth .72 mm.
      const plasticDissipation=.35*(pUpper+pLower);
      const hardeningEnergy=.6/.72*(pUpper*pUpper+pLower*pLower);
      const frictionDissipation=.25*(run.result.rows.upper.doseNmm+run.result.rows.lower.doseNmm);
      const energy=run.result.diagnostics.localEnergy;
      expect(plasticDissipation).toBeGreaterThan(0);
      expect(hardeningEnergy).toBeGreaterThan(0);
      expect(frictionDissipation).toBeGreaterThan(0);
      expect(energy.plasticNmm).toBeCloseTo(plasticDissipation,12);
      expect(energy.storedNmm).toBeCloseTo(hardeningEnergy,12);
      expect(energy.releasedNmm).toBe(0);
      expect(energy.geometryWorkNmm).toBe(0);
      expect(energy.contactWorkNmm)
        .toBeCloseTo(plasticDissipation+hardeningEnergy+frictionDissipation,12);
    }
  });

  it('preserves accumulated slip through yield and densification events when jaw steps are subdivided',()=>{
    for(const [upperCos,lowerCos] of [[.8,.8],[.8,.6]]) {
      const configure=(g:ReducedGeometry)=>{g.checkThroughMm=.68;};
      const fine=cycle(upperCos,lowerCos,.0001,.25,configure);
      for(const stepMm of [.1,.05]) {
        const coarse=cycle(upperCos,lowerCos,stepMm,.25,configure);
        for(const row of ['upper','lower'] as const) {
          expect(fine.result.rows[row].doseNmm).toBeGreaterThan(0);
          // The changing normal stiffness can make a sliding interface stick
          // again. A final clamp must not erase slip that happened earlier in
          // the same increment. This contact-only affine fixture has no route
          // changes or escape that would justify step-dependent wear exposure.
          expect(coarse.result.rows[row].doseNmm).toBeCloseTo(fine.result.rows[row].doseNmm,8);
        }
      }
    }
  });
});

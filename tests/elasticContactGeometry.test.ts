import { describe, expect, it } from "vitest";
import { BoxGeometry, Matrix4, Vector3 } from "three";
import type { WearGeometry } from "../src/wear/engine";
import { elasticContactCellPoint, makeElasticContactFrame, sampleElasticContactPatch } from "../src/wear/elasticContactGeometry";

function block(y0: number, y1: number): WearGeometry {
  const g=new BoxGeometry(4,y1-y0,4).translate(0,(y0+y1)/2,0);
  return { positions:new Float32Array(g.attributes.position.array),indices:new Uint32Array(g.index!.array) };
}
function transformed(g: WearGeometry,m: Matrix4): WearGeometry {
  const p=g.positions.slice(),v=new Vector3();
  for(let i=0;i<p.length;i+=3){v.fromArray(p,i).applyMatrix4(m);p.set(v.toArray(),i);}
  return {positions:p,indices:g.indices};
}
const options={frame:makeElasticContactFrame([0,0,0],[0,1,0]),spacingMm:.25,nx:9,nz:9};

describe("source-mesh geometry for a local coupled elastic contact patch",()=>{
  it("retains the physical signed gap, facing triangle slopes and world footprint",()=>{
    const p=sampleElasticContactPatch(block(.3,1),block(-1,0),options);
    expect(p.stats.validCells).toBe(81);
    expect(p.stats.minimumGapMm).toBeCloseTo(.3,6);
    expect(p.projectedCellAreaMm2).toBe(.0625);
    expect(p.stats.maxUpperSlope).toBe(0);
    expect(p.stats.maxOpposingNormalMismatchDeg).toBe(0);
    expect(elasticContactCellPoint(p,40,"lower")).toEqual([0,0,0]);
    expect(elasticContactCellPoint(p,0,"upper")[0]).toBe(-1);
    const overlap=sampleElasticContactPatch(block(-.1,1),block(-1,0),options);
    expect(overlap.stats.minimumGapMm).toBeCloseTo(-.1,6);
    expect(overlap.stats.overlappingCells).toBe(81);
  });

  it("is invariant to a common rigid transform of frame and both meshes",()=>{
    const axis=new Vector3(.2,.3,.7).normalize();
    const m=new Matrix4().makeRotationAxis(axis,.6).setPosition(10,-3,6);
    const n=new Vector3(0,1,0).transformDirection(m).toArray() as [number,number,number];
    const t=new Vector3(1,0,0).transformDirection(m).toArray() as [number,number,number];
    const frame=makeElasticContactFrame([10,-3,6],n,t);
    const p=sampleElasticContactPatch(transformed(block(.3,1),m),transformed(block(-1,0),m),{...options,frame});
    expect(p.stats.validCells).toBe(81);
    expect(p.stats.minimumGapMm).toBeCloseTo(.3,5);
    expect(p.stats.maxUpperSlope).toBeLessThan(1e-5);
    const point=new Vector3(...elasticContactCellPoint(p,40,"lower")).applyMatrix4(m.clone().invert());
    expect(point.length()).toBeLessThan(1e-5);
  });

  it("resamples fine geometry rather than interpolating a prior coarse grid",()=>{
    const g=new BoxGeometry(4,1,4,16,1,16).translate(0,-.5,0);
    const positions=new Float32Array(g.attributes.position.array);
    for(let i=0;i<positions.length;i+=3) if(positions[i+1]===0 && positions[i]===.25 && positions[i+2]===.25) positions[i+1]=.15;
    const lower={positions,indices:new Uint32Array(g.index!.array)};
    const coarse=sampleElasticContactPatch(block(.3,1),lower,{...options,spacingMm:.5,nx:7,nz:7});
    const fine=sampleElasticContactPatch(block(.3,1),lower,{...options,spacingMm:.25,nx:13,nz:13});
    expect(coarse.stats.minimumGapMm).toBeCloseTo(.3,6);
    expect(fine.stats.minimumGapMm).toBeCloseTo(.15,6);
    expect(fine.stats.maxLowerSlope).toBeGreaterThan(.5);
  });

  it("excludes unclosed rays instead of inventing a facing solid surface",()=>{
    const sheet={positions:new Float32Array([-3,.3,-3,3,.3,-3,3,.3,3,-3,.3,-3,3,.3,3,-3,.3,3])};
    const p=sampleElasticContactPatch(sheet,block(-1,0),options);
    expect(p.stats.openUpperRays).toBe(81);
    expect(p.stats.validCells).toBe(0);
    expect([...p.gapsMm].every(x=>x===Infinity)).toBe(true);
  });

  it("rejects invalid geometry controls and handles a parallel tangent hint",()=>{
    expect(makeElasticContactFrame([0,0,0],[1,0,0],[1,0,0]).normal).toEqual([1,0,0]);
    expect(()=>makeElasticContactFrame([0,0,0],[0,0,0])).toThrow();
    expect(()=>sampleElasticContactPatch(block(.3,1),block(-1,0),{...options,spacingMm:0})).toThrow();
    expect(()=>sampleElasticContactPatch(block(.3,1),block(-1,0),{...options,maxSurfaceDistanceMm:-1})).toThrow();
  });
});

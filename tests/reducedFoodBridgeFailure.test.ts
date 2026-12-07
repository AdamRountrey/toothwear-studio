import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {prepareReducedModel,runReducedBite,type ReducedGeometry} from '../src/wear/reducedFoodKernel.mjs';

const module=new WebAssembly.Module(new Uint8Array(readFileSync('src/wear/reducedFood.wasm')));

interface FractureSample {
  state:Float64Array;traction:number;opening:number;damage:number;stored:number;oldStored:number;
  fracture:number;release:number;extensionWork:number;complianceWork:number;snapped:boolean;valid:boolean;
}

/** Exercise the actual constitutive WASM export, independently of tooth routing,
 * contact stiffness, and the amount of material assigned to a bridge. Quantities
 * below are per fracture-section area: N/mm², mm, and N/mm. */
function tensileLaw(length:number,E=28,strength=2,G=.35) {
  let api:any;
  const instance=new WebAssembly.Instance(module,{env:{expm1:Math.expm1,log1p:Math.log1p,
    sin:Math.sin,cos:Math.cos,atan2:Math.atan2,
    memset(address:number,value:number,count:number){new Uint8Array(api.memory.buffer,address,count).fill(value);return address;}}});
  api=instance.exports;
  const stateAddress=Number(api.__heap_base.value),resultAddress=stateAddress+8*api.fractureStateDoubles();
  const resultSize=api.fractureResultDoubles();
  const needed=resultAddress+8*resultSize;
  if(needed>api.memory.buffer.byteLength)api.memory.grow(Math.ceil((needed-api.memory.buffer.byteLength)/65536));
  const state=new Float64Array(api.memory.buffer,stateAddress,3);
  state.set([0,length/E,0]);
  return (extension:number,newLength=length):FractureSample=>{
    api.fractureProbe(extension,newLength,E,strength,G,stateAddress,resultAddress);
    const values=new Float64Array(api.memory.buffer,resultAddress,resultSize);
    const flags=new DataView(api.memory.buffer,resultAddress+12*8,8);
    const sample={state:values.slice(0,3),traction:values[3],opening:values[4],damage:values[5],
      stored:values[6],oldStored:values[7],fracture:values[8],release:values[9],
      extensionWork:values[10],complianceWork:values[11],snapped:!!flags.getInt32(0,true),valid:!!flags.getInt32(4,true)};
    state.set(sample.state);
    return sample;
  };
}

it.each([1,5,30,45])('spends the same fracture energy for a %s mm span and accounts separately for snap release',length=>{
  const E=28,strength=2,G=.35,C=length/E;
  const elasticPeak=strength*C,crackCompletion=2*G/strength;
  const finalExtension=1.2*Math.max(elasticPeak,crackCompletion);
  const expectedRelease=Math.max(0,.5*strength*strength*C-G);
  for(const increments of [1,200]) {
    const advance=tensileLaw(length,E,strength,G);
    let work=0,fracture=0,release=0,last:FractureSample|undefined;
    for(let i=0;i<=increments;i++) {
      const sample=advance(finalExtension*i/increments);
      expect(sample.valid).toBe(true);
      expect(sample.traction).toBeGreaterThanOrEqual(0);
      expect(sample.traction).toBeLessThanOrEqual(strength+1e-10);
      expect(sample.fracture).toBeGreaterThanOrEqual(-1e-12);
      expect(sample.release).toBeGreaterThanOrEqual(-1e-12);
      work+=sample.extensionWork+sample.complianceWork;fracture+=sample.fracture;release+=sample.release;last=sample;
    }
    expect(fracture).toBeCloseTo(G,10);
    expect(release).toBeCloseTo(expectedRelease,10);
    expect(last!.traction).toBe(0);
    expect(last!.stored).toBe(0);
    expect(work).toBeCloseTo(G+expectedRelease,10);
    // A broken material connection cannot regain strength on reopening.
    const reopened=advance(0),reloaded=advance(finalExtension/2);
    for(const sample of [reopened,reloaded]) {
      expect(sample.valid).toBe(true);
      expect(sample.traction).toBe(0);
      expect(sample.fracture).toBe(0);
      expect(sample.damage).toBe(1);
    }
  }
});

it('unloads and reloads a partially torn strip without healing or spending fracture energy twice',()=>{
  const E=28,strength=2,G=.35,length=1,C=length/E;
  const wc=2*G/strength,w=.4*wc,traction=strength*(1-w/wc);
  const extension=C*traction+w;
  const advance=tensileLaw(length,E,strength,G),loaded=advance(extension);
  expect(loaded.valid).toBe(true);
  expect(loaded.traction).toBeCloseTo(traction,11);
  expect(loaded.opening).toBeCloseTo(w,11);
  expect(loaded.fracture).toBeCloseTo(.5*strength*w,11);
  const unloaded=advance(0),reloaded=advance(extension);
  expect(unloaded.traction).toBe(0);
  expect(unloaded.stored).toBe(0);
  expect(unloaded.fracture).toBe(0);
  expect(reloaded.fracture).toBe(0);
  expect(reloaded.traction).toBeCloseTo(loaded.traction,11);
  expect(reloaded.state[2]).toBeCloseTo(loaded.state[2],11);
  expect(unloaded.extensionWork+reloaded.extensionWork).toBeCloseTo(0,11);
});

it('accounts for changes in elastic gauge length at fixed extension without inventing fracture work',()=>{
  const E=28,extension=.02,advance=tensileLaw(1,E);
  const loaded=advance(extension),longer=advance(extension,30),restored=advance(extension,1);
  expect(loaded.valid&&longer.valid&&restored.valid).toBe(true);
  expect(longer.traction).toBeCloseTo(E*extension/30,12);
  expect(longer.extensionWork).toBe(0);
  expect(longer.complianceWork).toBeCloseTo(longer.stored-loaded.stored,12);
  expect(longer.complianceWork).toBeLessThan(0);
  expect(restored.complianceWork).toBeGreaterThan(0);
  expect(longer.complianceWork+restored.complianceWork).toBeCloseTo(0,12);
  expect(longer.fracture+restored.fracture).toBe(0);
  expect(longer.release+restored.release).toBe(0);
});

/** Two loaded supports and an intervening passage that closes, then opens.
 * Very high tensile thresholds isolate geometric obstruction from tearing. */
function closingCorridor(limit=.5):ReducedGeometry {
  const sites=Array.from({length:13},(_,cell)=>{
    const r=200+cell,anchor=cell===0||cell===12;
    return {node:{cell,x:r,z:0,r,metric:r/200,referenceArc:0,cosPlane:1,total:.24,mask:1,
      lo:cell===0?-.8:anchor?-.2:cell===6?-.1:-20,
      hi:cell===0?-.2:anchor?.4:cell===6?.4:20,
      upperCos:.8,lowerCos:.6},projectedAreaMm2:1,exitDistanceMm:5};
  });
  return {grid:{nx:13,nz:1},spacing:1,sites,patchColumns:[],feed:{leaves:[{thickness:.24}]},
    referenceRadius:200,initialOpening:0,initialClosureMm:-1,checkThroughMm:limit,
    setup:{torqueNm:1000,stiffnessNPerMm3:47.2},material:{compressionModulusMPa:4,crushYieldMPa:.35,
      crushHardeningMPa:.6,maxPlasticStrain:.72,minimumThicknessFraction:.12,membraneModulusMPa:28,
      tearStrengthMPa:100,tearEnergyNPerMm:100}};
}

function run(geometry=closingCorridor()) {
  const frames:{phase:string;q:number;clear:number;bridge:Float64Array;damage:Float64Array;coverage:number[]}[]=[];
  const result=runReducedBite(prepareReducedModel(geometry,{connectivity:'neighbor',friction:.25},module),{
    stepMm:.01,capture:{maxFrames:400,onFrame:(point,state)=>frames.push({phase:point.phase,q:point.closureMm,
      clear:point.clearBridges??0,bridge:state.bridgeHistory!.slice(),damage:state.damage.slice(0,state.n),
      coverage:Array.from({length:state.n},(_,i)=>state.history[8*i+1])})}});
  return {result,frames};
}

it('keeps a narrow positive-gap passage connected without creating tensile damage or food escape',()=>{
  // The final gap is about 0.01075 mm, below the old 0.0288 mm hard routing
  // floor. Thickness still belongs to compression; the membrane centreline
  // should not declare material destruction solely because this gap is small.
  const {result,frames}=run(closingCorridor(.475));
  const potential=frames[0].clear;
  expect(potential).toBeGreaterThan(0);
  expect(result.stopClosureMm).toBeCloseTo(.475,10);
  for(const frame of frames) {
    expect(frame.clear).toBe(potential);
    expect([...frame.damage].every(value=>value===0)).toBe(true);
    expect(frame.coverage.every(value=>value===1)).toBe(true);
    for(let i=0;i<frame.bridge.length;i+=12)expect(frame.bridge[i+3]).toBe(0);
  }
  expect(result.diagnostics.escapedMm3).toBe(0);
  // Contact still loads and abrades both faces; this must not be implemented
  // by suppressing the entire food calculation when a route is obstructed.
  expect(result.diagnostics.atReversal.upperFoodN).toBeGreaterThan(0);
  expect(result.diagnostics.atReversal.lowerFoodN).toBeGreaterThan(0);
  expect(result.rows.upper.doseNmm).toBeGreaterThan(0);
  expect(result.rows.lower.doseNmm).toBeGreaterThan(0);
});

it('reverses at an unrepresentable overlapping passage without accepting destruction or a through-tooth route',()=>{
  const {result,frames}=run();
  expect(result.diagnostics.stopReason).toBe('routing-limit');
  expect(result.stopClosureMm).toBeLessThan(.5);
  expect(result.stopClosureMm).toBeGreaterThan(.4);
  expect(frames.some(frame=>frame.phase==='opening')).toBe(true);
  expect(frames.at(-1)!.q).toBeCloseTo(-1,10);
  expect(result.diagnostics.escapedMm3).toBe(0);
  const potential=frames[0].clear;
  for(const frame of frames) {
    expect(frame.clear).toBe(potential);
    expect([...frame.damage].every(value=>value===0)).toBe(true);
    expect(frame.coverage.every(value=>value===1)).toBe(true);
    for(let i=0;i<frame.bridge.length;i+=12)expect(frame.bridge[i+3]).toBe(0);
  }
});

it('reports invalid route geometry rather than turning it into material failure',()=>{
  const geometry=closingCorridor(.475);
  // Cell order is radial in this representation. An invalid ordering is a
  // numerical/model-input error, not evidence that a real leaf was severed.
  geometry.sites[6].node.r=199;
  expect(()=>run(geometry)).toThrow(/rout|geometry/i);
});

function firstPeakCorridor(){
  // Deliberately tiny area and very weak, well-gripped material make a sharp
  // tensile peak dominate local compression. This isolates event ordering; it
  // is a numerical diagnostic, not a proposed physical leaf material.
  const geometry=closingCorridor();
  for(const site of geometry.sites){site.projectedAreaMm2=1e-5;site.node.upperCos=site.node.lowerCos=1;}
  geometry.sites[6].node.hi=20;
  geometry.material.tearStrengthMPa=.001;
  geometry.material.tearEnergyNPerMm=.001*.001*.5/(2*28);
  return geometry;
}

it('checks the intact tensile force peak before a coarse jaw step can jump past rupture',()=>{
  const geometry=firstPeakCorridor();
  const simulate=()=>runReducedBite(prepareReducedModel(geometry,
    {connectivity:'neighbor',friction:1e5,lockCoverage:true},module),{stepMm:.1});
  const unloadedLimit=simulate(),closing=unloadedLimit.trace.filter(point=>point.phase==='closing');
  const firstTorn=closing.findIndex(point=>point.tornBridges!>0);
  expect(firstTorn).toBeGreaterThan(0);
  const before=closing[firstTorn-1],after=closing[firstTorn];
  expect(before.torqueNm).toBeGreaterThan(after.torqueNm*2);
  geometry.setup.torqueNm=(before.torqueNm+after.torqueNm)/2;
  const limited=simulate(),reversal=limited.diagnostics.atReversal;
  expect(limited.diagnostics.stopReason).toBe('torque-limit');
  expect(reversal.tornBridges).toBe(0);
  expect(reversal.closureMm).toBeLessThan(before.closureMm);
  expect(reversal.torqueNm).toBeGreaterThanOrEqual(geometry.setup.torqueNm);
  // The solver locates jaw events to 1e-7 mm; this intentionally sharp peak
  // spans only micrometres, so allow the corresponding force quantization.
  expect(reversal.torqueNm).toBeLessThan(geometry.setup.torqueNm*1.05);
});

it('treats a failed equilibrium query during fracture-event bisection as an invalid upper bound',()=>{
  // Inject at the WASM boundary so the real event selection and rollback code
  // still executes. A failure flag makes evaluate() return NaN independently
  // of the tensile-event flag; neither should be mistaken for a valid query.
  const prepared:any=prepareReducedModel(firstPeakCorridor(),
    {connectivity:'neighbor',friction:1e5,lockCoverage:true},module);
  const native=prepared.wasm,totals=prepared.views[8];
  let armed=false,injected=false,failedQuery=NaN,nextQuery=NaN;
  prepared.wasm={...native,advance(...args:number[]){
    native.advance(...args);
    const to=args[12],commit=args[13];
    if(commit&&totals[33]<1)armed=true;
    if(!commit&&armed&&!injected){
      injected=true;failedQuery=to;totals[23]=1;totals[33]=1;
    }else if(!commit&&injected&&!Number.isFinite(nextQuery))nextQuery=to;
  }};
  const result=runReducedBite(prepared,{stepMm:.1});
  expect(injected).toBe(true);
  expect(nextQuery).toBeLessThan(failedQuery);
  for(const point of result.trace){
    expect(Number.isFinite(point.closureMm)).toBe(true);
    expect(Number.isFinite(point.torqueNm)).toBe(true);
  }
});

it.each(['fracture','route'] as const)('discards and restores a failed final %s-refinement commit',kind=>{
  const prepared:any=prepareReducedModel(kind==='fracture'?firstPeakCorridor():closingCorridor(),
    {connectivity:'neighbor',friction:kind==='fracture'?1e5:.25,lockCoverage:true},module);
  const native=prepared.wasm,totals=prepared.views[8];
  const persistent=[1,3,5,10,15,17,18].map(index=>prepared.views[index] as Float64Array);
  let armed=false,refining=false,injected=false;
  let accepted:Float64Array[]=[];
  prepared.wasm={...native,advance(...args:number[]){
    native.advance(...args);
    const commit=args[13];
    if(commit&&refining&&!injected){
      injected=true;totals[23]=1;
      // A failed native commit may have partially updated any history. Mark
      // every allocated persistent buffer to verify the complete transaction.
      for(const values of persistent)if(values.length)values[0]+=12345;
    }
    if(commit&&(kind==='fracture'?totals[33]<1:totals[29]>0))armed=true;
    if(!commit&&armed)refining=true;
  }};
  expect(()=>runReducedBite(prepared,{stepMm:.1,capture:{maxFrames:10000,onFrame:point=>{
    expect(Number.isFinite(point.torqueNm)).toBe(true);
    expect(injected).toBe(false);
    accepted=persistent.map(values=>values.slice());
  }}})).toThrow(/failed after jaw-event refinement.*discarded/i);
  expect(injected).toBe(true);
  expect(accepted.length).toBe(persistent.length);
  for(let i=0;i<persistent.length;i++)expect([...persistent[i]]).toEqual([...accepted[i]]);
});

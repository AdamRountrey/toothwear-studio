import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CONTACT_SPHERE_RADIUS_MM, contactSpherePatches, type ContactCheckPatch, type ContactCheckRequest, type ContactCheckResponse, type ContactCheckResult } from "./contactCheckData";
import fixtureUrl from "./fixtures/elasticContactThreeTooth.json?url";
import "./contactCheck.css";

type Vec = [number,number,number];
interface Fixture {
  notice:string;
  source:{scene:string;geometryMethod:string;displayMethod:string};
  seating:{method:string;uncertaintyMm:number;normalMismatchDeg:number};
  frame:{originMm:Vec;tangentU:Vec;normal:Vec;tangentV:Vec};
  display:{upper:{positions:number[]};lower:{positions:number[]}};
  patches:(ContactCheckPatch & {id:string;stats:{minimumGapMm:number;maxOpposingNormalMismatchDeg:number}})[];
}
const fmt=(n:number, digits=3)=>Number.isFinite(n)?n.toLocaleString(undefined,{maximumFractionDigits:digits}):"—";
function color(t:number) {
  const c=new THREE.Color(); c.setHSL((1-Math.min(1,Math.max(0,t)))*.65,.85,.50);
  return `#${c.getHexString(THREE.SRGBColorSpace)}`;
}

function PressureMap({data,maximum}:{data:ContactCheckResult;maximum:number}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const [pick,setPick]=useState<number|null>(null);
  const {patch,result}=data;
  useEffect(()=>{
    const ctx=canvas.current?.getContext("2d"); if(!ctx)return;
    const s=420; ctx.clearRect(0,0,s,s);
    for(let i=0;i<patch.xMm.length;i++) {
      const ix=i%patch.nx,iz=Math.floor(i/patch.nx),p=result.pressuresMPa[i];
      ctx.fillStyle=patch.gapsMm[i]===null?"#2d3945":p>0?color(p/maximum):"#e3e9ed";
      const x0=Math.floor(ix*s/patch.nx),y0=Math.floor((patch.nz-iz-1)*s/patch.nz);
      ctx.fillRect(x0,y0,Math.ceil((ix+1)*s/patch.nx)-x0,Math.ceil((patch.nz-iz)*s/patch.nz)-y0);
    }
    ctx.strokeStyle="#9da9b7";ctx.lineWidth=1;ctx.strokeRect(.5,.5,s-1,s-1);
  },[data,maximum]);
  return <div className="contact-map">
    <h3>{patch.label} · {fmt(patch.spacingMm,3)} mm cells</h3>
    <canvas ref={canvas} width={420} height={420} aria-label={`${patch.label} pressure map in the local tangent plane`}
      onMouseLeave={()=>setPick(null)} onMouseMove={event=>{
        const b=event.currentTarget.getBoundingClientRect();
        const x=Math.min(patch.nx-1,Math.max(0,Math.floor((event.clientX-b.left)/b.width*patch.nx)));
        const z=Math.min(patch.nz-1,Math.max(0,patch.nz-1-Math.floor((event.clientY-b.top)/b.height*patch.nz)));
        setPick(z*patch.nx+x);
      }}/>
    <div className="contact-axis">Local tangent plane · {fmt(patch.nx*patch.spacingMm)} × {fmt(patch.nz*patch.spacingMm)} mm</div>
    <p className="contact-hover">{pick===null?"Hover to inspect a cell. Pale gray = no pressure; dark gray = no opposing surface.":
      `u ${fmt(patch.xMm[pick])}, v ${fmt(patch.zMm[pick])} mm · ${fmt(result.pressuresMPa[pick],1)} MPa · ${fmt(result.forcesN[pick])} N`}</p>
    <dl>
      <div><dt>Contact area</dt><dd>{fmt(result.contactAreaMm2,5)} mm²</dd></div>
      <div><dt>Peak pressure</dt><dd>{fmt(result.maxPressureMPa,1)} MPa</dd></div>
      <div><dt>Further approach</dt><dd>{fmt(result.approachMm*1000,2)} μm</dd></div>
      <div><dt>Loaded cells</dt><dd>{result.contactCount}</dd></div>
      <div><dt>Assembly + solve</dt><dd>{fmt(result.prepareMs,1)} + {fmt(result.solveMs,1)} ms</dd></div>
    </dl>
  </div>;
}

function ToothContext({fixture}:{fixture:Fixture}) {
  const host=useRef<HTMLDivElement>(null);
  const [upper,setUpper]=useState(true),[lower,setLower]=useState(true),[close,setClose]=useState(false);
  useEffect(()=>{
    if(!host.current)return;
    const scene=new THREE.Scene();scene.background=new THREE.Color("#101e2b");
    const renderer=new THREE.WebGLRenderer({antialias:true});renderer.setPixelRatio(Math.min(devicePixelRatio,2));host.current.appendChild(renderer.domElement);
    const camera=new THREE.PerspectiveCamera(40,1,.005,2000),controls=new OrbitControls(camera,renderer.domElement);
    const all=new THREE.Box3();const disposable:(THREE.BufferGeometry|THREE.Material)[]=[];
    for(const [key,visible] of [["upper",upper],["lower",lower]] as const) {
      const g=new THREE.BufferGeometry();g.setAttribute("position",new THREE.Float32BufferAttribute(fixture.display[key].positions,3));g.computeBoundingBox();all.union(g.boundingBox!);
      const m=new THREE.PointsMaterial({color:key==="upper"?"#e0c895":"#67c9c4",size:close?.025:.13,sizeAttenuation:true});
      const points=new THREE.Points(g,m);points.visible=visible;scene.add(points);disposable.push(g,m);
    }
    const origin=new THREE.Vector3(...fixture.frame.originMm);
    const frame=fixture.frame;
    const basis=new THREE.Matrix4().makeBasis(new THREE.Vector3(...frame.tangentU),new THREE.Vector3(...frame.normal),new THREE.Vector3(...frame.tangentV));
    const patch=fixture.patches[fixture.patches.length-1],size=patch.spacingMm*patch.nx;
    const box=new THREE.BoxGeometry(size,.04,size),edges=new THREE.EdgesGeometry(box),lineMaterial=new THREE.LineBasicMaterial({color:"#ff6e65",depthTest:false});
    const marker=new THREE.LineSegments(edges,lineMaterial);marker.position.copy(origin);marker.quaternion.setFromRotationMatrix(basis);marker.renderOrder=10;scene.add(marker);disposable.push(box,edges,lineMaterial);
    const target=close?origin:all.getCenter(new THREE.Vector3()),span=close?size*4:all.getSize(new THREE.Vector3()).length();
    camera.position.copy(target).add(new THREE.Vector3(.35,.30,1).normalize().multiplyScalar(span*1.25));controls.target.copy(target);controls.update();
    const resize=()=>{if(!host.current)return;const w=host.current.clientWidth,h=320;renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix();};resize();
    const observer=new ResizeObserver(resize);observer.observe(host.current);
    let handle=0;const render=()=>{handle=requestAnimationFrame(render);controls.update();renderer.render(scene,camera);};render();
    return()=>{cancelAnimationFrame(handle);observer.disconnect();controls.dispose();for(const d of disposable)d.dispose();renderer.dispose();renderer.domElement.remove();};
  },[fixture,upper,lower,close]);
  return <section className="contact-context"><h2>Where this patch sits</h2><div ref={host}/>
    <div className="contact-context-controls"><label><input type="checkbox" checked={upper} onChange={e=>setUpper(e.target.checked)}/>Upper</label><label><input type="checkbox" checked={lower} onChange={e=>setLower(e.target.checked)}/>Lower</label><button onClick={()=>setClose(v=>!v)}>{close?"Show all three teeth":"Zoom to patch"}</button></div>
    <p>The red outline marks the sampled tangent-plane window. Drag to orbit; scroll to zoom. The crown display is a point-cloud preview; the contact gaps were sampled from the full source triangles. No deformation is exaggerated or applied to this preview.</p>
  </section>;
}

export function ContactCheck() {
  const [fixture,setFixture]=useState<Fixture|null>(null),[caseId,setCaseId]=useState("sphere");
  const [force,setForce]=useState(100),[young,setYoung]=useState(80),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [fixtureError,setFixtureError]=useState("");
  const [response,setResponse]=useState<Extract<ContactCheckResponse,{results:unknown}>|null>(null);
  const worker=useRef<Worker|null>(null),request=useRef(0);
  useEffect(()=>{const previous=document.title;document.title="Contact mechanics check · Toothwear Studio";return()=>{document.title=previous;};},[]);
  useEffect(()=>{let canceled=false;fetch(fixtureUrl).then(r=>{if(!r.ok)throw Error("The tooth contact fixture could not load.");return r.json();}).then(data=>{if(!canceled)setFixture(data);}).catch(e=>{if(!canceled)setFixtureError(String(e));});return()=>{canceled=true;};},[]);
  useEffect(()=>{
    const w=new Worker(new URL("./contactCheck.worker.ts",import.meta.url),{type:"module"});worker.current=w;
    w.onmessage=(event:MessageEvent<ContactCheckResponse>)=>{if(event.data.id!==request.current)return;setBusy(false);if("error"in event.data)setError(event.data.error);else{setResponse(event.data);setError("");}};
    w.onerror=()=>{setBusy(false);setError("The contact worker stopped unexpectedly. Reload this view to retry.");};
    return()=>{w.terminate();worker.current=null;};
  },[]);
  useEffect(()=>{
    if(!worker.current || caseId==="teeth"&&!fixture)return;
    setBusy(true);setResponse(null);setError("");
    const patches=caseId==="sphere"?contactSpherePatches():fixture!.patches.slice(-2).map((p,i)=>({...p,label:i?"Fine":"Coarse"}));
    worker.current.postMessage({id:++request.current,patches,forceN:force,youngGPa:young} satisfies ContactCheckRequest);
  },[caseId,force,young,fixture]);
  const results=response?.results??[],maximum=Math.max(1,...results.map(r=>r.result.maxPressureMPa));
  const coarse=results[0]?.result,fine=results[1]?.result;
  const eStar=young*1000/(2*(1-.3*.3)),a=Math.cbrt(3*force*CONTACT_SPHERE_RADIUS_MM/(4*eStar));
  const exact={area:Math.PI*a*a,approach:a*a/CONTACT_SPHERE_RADIUS_MM,pressure:3*force/(2*Math.PI*a*a)};
  const difference=(a:number,b:number)=>Math.abs(a-b)/Math.max(Math.abs(a),1e-20)*100;
  const warnings=results.flatMap(({patch,result,boundaryForceFraction})=>[
    ...(!result.converged?[`${patch.label}: contact constraints did not converge.`]:[]),
    ...(boundaryForceFraction>1e-6?[`${patch.label}: pressure reaches the window boundary. A larger domain is needed.`]:[]),
    ...(result.contactCount<16?[`${patch.label}: only ${result.contactCount} loaded cells. This patch is poorly resolved.`]:[]),
  ]);
  if(fine&&coarse&&difference(coarse.maxPressureMPa,fine.maxPressureMPa)>10)warnings.push("Peak pressure changes by more than 10% with grid refinement. Do not use it as a stable wear input.");
  if(caseId==="teeth"&&fine)warnings.push(`This elastic calculation predicts a peak of ${fmt(fine.maxPressureMPa/1000,2)} GPa. Damage and the enamel–dentine structure are not modeled; this is not a biologically validated pressure.`);
  if(results.some(r=>r.maximumLoadedSlope>.5))warnings.push("Some loaded surface slopes exceed 0.5 relative to the patch plane. The small-slope contact approximation needs review.");
  return <main className="contact-check">
    <header><a href={location.pathname}>← Toothwear Studio</a><span>Experimental · not for research use</span></header>
    <h1>Contact mechanics check</h1>
    <p className="contact-intro">See how a small elastic contact patch carries load. Each loaded cell deforms its neighbors through the same elastic solid. The tooth attachments stay fixed. This check does not wear the teeth or change your simulation.</p>
    <div className="contact-controls">
      <label>Geometry<select value={caseId} onChange={e=>setCaseId(e.target.value)}><option value="sphere">Sphere–plane · analytical check</option><option value="teeth" disabled={!fixture}>Three scanned teeth · local patch</option></select></label>
      <label>Force on this patch<select value={force} onChange={e=>setForce(Number(e.target.value))}>{[30,100,200].map(f=><option key={f} value={f}>{f} N</option>)}</select></label>
      <label>Young’s modulus · each tooth<select value={young} onChange={e=>setYoung(Number(e.target.value))}>{[70,80,100].map(e=><option key={e} value={e}>{e} GPa</option>)}</select></label>
      <button disabled={!response||busy} onClick={()=>{const blob=new Blob([JSON.stringify({version:1,createdAt:new Date().toISOString(),caseId,forceN:force,youngGPa:young,poissonRatio:.3,source:caseId==="teeth"?fixture?.source:{radiusMm:CONTACT_SPHERE_RADIUS_MM,gap:"Parabolic Hertz gap"},seating:caseId==="teeth"?fixture?.seating:undefined,results:response},(_key,value)=>ArrayBuffer.isView(value)?Array.from(value as unknown as ArrayLike<number>):value,2)],{type:"application/json"});const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download=`contact-check-${caseId}-${force}N.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}}>Download results</button>
    </div>
    <p className="contact-scope">{caseId==="sphere"?"A 6.35 mm effective-radius paraboloid against a plane; both bodies use the same material. The analytical Hertz solution is the reference.":"Archived one-upper/two-lower crown arrangement, seated vertically at first contact. This is a local geometry check, not your current setup or a simulation of the full 160 N·m hinge load."}</p>
    {busy&&<p role="status">Solving both resolutions in WebAssembly…</p>}{error&&<p role="alert" className="contact-warning">{error}</p>}{fixtureError&&<p role="alert" className="contact-warning">{fixtureError} Reload to retry the scanned-tooth example; the sphere check remains available.</p>}
    {!!results.length&&<><div className="contact-scale"><span>0 MPa</span><i/><span>{fmt(maximum,0)} MPa · shared scale</span></div><div className="contact-maps">{results.map(r=><PressureMap key={r.patch.label} data={r} maximum={maximum}/>)}</div>
      <section><h2>Does refinement change the answer?</h2><p>Both maps use independently sampled geometry. Cell counts and pixel boundaries can change even when integrated load and approach agree. Further approach is measured from the same fixed rigid pose, including any signed gap, rather than resetting first contact separately on each grid. Percentage differences use the coarse value as the denominator. Solver convergence alone does not establish physical accuracy.</p>
      <div className="contact-table-wrap"><table><thead><tr><th>Quantity</th><th>Coarse</th><th>Fine</th><th>{caseId==="sphere"?"Hertz reference":"Coarse → fine difference"}</th></tr></thead><tbody>
        <tr><th>Contact area (mm²)</th><td>{fmt(coarse!.contactAreaMm2,5)}</td><td>{fmt(fine!.contactAreaMm2,5)}</td><td>{caseId==="sphere"?fmt(exact.area,5):`${fmt(difference(coarse!.contactAreaMm2,fine!.contactAreaMm2),1)}%`}</td></tr>
        <tr><th>Further approach (μm)</th><td>{fmt(coarse!.approachMm*1000,3)}</td><td>{fmt(fine!.approachMm*1000,3)}</td><td>{caseId==="sphere"?fmt(exact.approach*1000,3):`${fmt(difference(coarse!.approachMm,fine!.approachMm),1)}%`}</td></tr>
        <tr><th>Peak pressure (MPa)</th><td>{fmt(coarse!.maxPressureMPa,1)}</td><td>{fmt(fine!.maxPressureMPa,1)}</td><td>{caseId==="sphere"?fmt(exact.pressure,1):`${fmt(difference(coarse!.maxPressureMPa,fine!.maxPressureMPa),1)}%`}</td></tr>
      </tbody></table></div>
      <p>Force residual: {Math.max(...results.map(r=>Math.abs(r.result.forceResidualN))).toExponential(1)} N. Contact constraint residual: {Math.max(...results.map(r=>r.result.complementarityMm)).toExponential(1)} mm. Total computation: {fmt(response!.totalMs,1)} ms, including matrix assembly; geometry preparation and first-time WASM download are excluded.</p>
      {caseId==="teeth"&&<p>On the fine grid, the force-weighted mean difference between the opposing surface normals is {fmt(results[1].meanLoadedNormalMismatchDeg,2)}°. The maximum loaded surface slope is {fmt(results[1].maximumLoadedSlope)}. These checks apply where pressure acts, not to unloaded parts of the crop.</p>}
      {warnings.map(w=><p className="contact-warning" key={w}>{w}</p>)}
      </section></>}
    {caseId==="teeth"&&fixture&&<><ToothContext fixture={fixture}/><p className="contact-warning">The mesh is treated as the true surface. Nearby source triangles have median edge lengths of about 0.13 mm (upper) and 0.16 mm (lower). Refining contact cells to 0.025 mm resolves those planar facets; it does not improve the anatomical scan. Sharp joins and scanning noise may concentrate pressure. This archived arrangement also predates adaptive row spacing and is not a validated whole-jaw configuration.</p></>}
    <section className="contact-explanation"><h2>What this model means</h2>
      <p>Pressure causes a small, reversible displacement of both surfaces. The response is coupled over the patch using the elastic half-space kernel, integrated over square cells. The solver distributes the prescribed normal force so that pressure is nonnegative and separated surfaces carry no load. It does not use independent soft tooth columns, Gaussian pressure spreading, permanent deformation, or tooth motion in a socket.</p>
      <p>The selected {young} GPa modulus per tooth and fixed 0.30 Poisson ratio combine to an effective pair modulus of {fmt(eStar/1000,2)} GPa. The default modulus is 80 GPa. These are human-enamel analogue assumptions, not measured Camarasaurus properties. Real enamel is anisotropic, sits over softer dentine, and can crack. This small, homogeneous elastic model omits those effects. <a href="https://pubmed.ncbi.nlm.nih.gov/30261480/" target="_blank" rel="noreferrer">Enamel elasticity measurements</a>.</p>
      <p>A small solver residual means the numerical contact equations were satisfied. It does not mean that gigapascal pressures are biologically sustainable. The elastic approximation is most credible when the patch is small relative to crown curvature and tissue thickness, and before damage. Surface scans do not supply enamel thickness. <a href="https://doi.org/10.1016/j.jmbbm.2016.02.030" target="_blank" rel="noreferrer">Enamel contact fatigue study</a>.</p>
      <p>This is a diagnostic step toward pressure-driven wear. It supplies neither a calibrated wear coefficient nor sliding motion, and it is not yet connected to repeated bites or food abrasion. <a href="https://doi.org/10.1016/S0043-1648(99)00113-1" target="_blank" rel="noreferrer">Coupled elastic contact method</a>.</p>
    </section>
  </main>;
}

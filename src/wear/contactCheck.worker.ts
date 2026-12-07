import { solveElasticContact, reducedElasticModulus } from "./elasticContactPatch.mjs";
import { boundaryLoadFraction, contactCheckInput, type ContactCheckRequest, type ContactCheckResponse } from "./contactCheckData";

let modulePromise: Promise<WebAssembly.Module> | undefined;
self.onmessage = async (event: MessageEvent<ContactCheckRequest>) => {
  const request = event.data;
  try {
    modulePromise ??= fetch(new URL("./elasticContact.wasm", import.meta.url)).then(async r => {
      if (!r.ok) throw Error(`Contact solver could not load (${r.status}).`);
      return WebAssembly.compile(await r.arrayBuffer());
    });
    const module = await modulePromise, start = performance.now();
    const reduced = reducedElasticModulus(request.youngGPa*1000,.3,request.youngGPa*1000,.3);
    const results = request.patches.map(patch => {
      const result=solveElasticContact({...contactCheckInput(patch,reduced),forceN:request.forceN},module);
      let maximumLoadedSlope=0,meanLoadedNormalMismatchDeg=0;
      if(patch.upperSlopes&&patch.lowerSlopes)for(let i=0;i<result.forcesN.length;i++)if(result.forcesN[i]>1e-10*request.forceN){
        const ux=patch.upperSlopes[2*i]??0,uz=patch.upperSlopes[2*i+1]??0,lx=patch.lowerSlopes[2*i]??0,lz=patch.lowerSlopes[2*i+1]??0;
        maximumLoadedSlope=Math.max(maximumLoadedSlope,Math.hypot(ux,uz),Math.hypot(lx,lz));
        const cosine=(1+ux*lx+uz*lz)/(Math.hypot(1,ux,uz)*Math.hypot(1,lx,lz));
        meanLoadedNormalMismatchDeg+=result.forcesN[i]/request.forceN*Math.acos(Math.max(-1,Math.min(1,cosine)))*180/Math.PI;
      }
      return {patch,result,boundaryForceFraction:boundaryLoadFraction(patch,result.forcesN),maximumLoadedSlope,meanLoadedNormalMismatchDeg};
    });
    self.postMessage({id:request.id,results,totalMs:performance.now()-start} satisfies ContactCheckResponse);
  } catch (error) {
    self.postMessage({id:request.id,error:error instanceof Error ? error.message : String(error)} satisfies ContactCheckResponse);
  }
};

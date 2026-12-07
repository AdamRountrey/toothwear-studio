const MAX_CELLS=2048,MAX_CACHE=4_000_000,MAX_BYTES=80*1024*1024;

/** Prepare a bounded dense elastic half-space influence operator. Coordinates
 * must be distinct centres of equal square cells in one common tangent plane.
 * Infinite positive gaps represent absent material and are excluded, not filled.
 */
export function prepareElasticContact(input,compiled){
    const started=performance.now();
    const {xMm,zMm,gapsMm,spacingMm:h,reducedModulusMPa:E}=input;
    if(!xMm||!zMm||!gapsMm||xMm.length!==zMm.length||xMm.length!==gapsMm.length||
        !(h>0&&Number.isFinite(h)&&E>0&&Number.isFinite(E)))throw Error('Invalid elastic contact grid or modulus.');
    if(gapsMm.length>65536)throw Error('Elastic contact input exceeds the 65,536-cell crop budget.');
    const valid=[];
    for(let i=0;i<gapsMm.length;i++){
        if(!Number.isFinite(xMm[i])||!Number.isFinite(zMm[i]))throw Error('Contact coordinates must be finite.');
        if(gapsMm[i]===Infinity)continue;
        if(!Number.isFinite(gapsMm[i]))throw Error('Contact gaps must be finite or positive Infinity.');
        valid.push(i);
    }
    const n=valid.length;
    if(n<1||n>MAX_CELLS)throw Error(`Elastic patch needs 1–${MAX_CELLS} valid cells; received ${n}. Reduce the patch extent or resolution.`);
    const minX=Math.min(...valid.map(i=>xMm[i])),minZ=Math.min(...valid.map(i=>zMm[i]));
    const minGap=Math.min(...valid.map(i=>gapsMm[i]));
    const ix=[],iz=[],keys=new Set();let maxX=0,maxZ=0;
    for(const i of valid){
        const xx=(xMm[i]-minX)/h,zz=(zMm[i]-minZ)/h,a=Math.round(xx),b=Math.round(zz);
        if(Math.abs(xx-a)>1e-6||Math.abs(zz-b)>1e-6)throw Error('Contact cells must lie on a uniform square grid.');
        const key=`${a},${b}`;if(keys.has(key))throw Error('Duplicate elastic contact cell.');keys.add(key);
        ix.push(a);iz.push(b);maxX=Math.max(maxX,a);maxZ=Math.max(maxZ,b);
    }
    const cacheSize=(maxX+1)*(maxZ+1);
    if(cacheSize>MAX_CACHE)throw Error('Elastic contact grid extent exceeds the bounded influence-cache budget.');
    const {exports:api}=new WebAssembly.Instance(compiled,{env:{asinh:Math.asinh}});
    // Each array is double-aligned; grid index views use only 4*n of their 8*n
    // reservation. Budget includes the compiled module's stack and heap base.
    const lengths=[n,n,n,n*n,cacheSize,n,n,n*5,10];
    let end=Math.ceil(Number(api.__heap_base.value)/8);
    const offsets=lengths.map(length=>{const start=end;end+=length;return start*8;});
    if(end*8>MAX_BYTES)throw Error('Elastic contact workspace exceeds its 80 MiB budget.');
    const pages=Math.ceil((end*8-api.memory.buffer.byteLength)/65536);
    if(pages>0)api.memory.grow(pages);
    const views=lengths.map((length,i)=>new Float64Array(api.memory.buffer,offsets[i],length));
    new Int32Array(api.memory.buffer,offsets[0],n).set(ix);
    new Int32Array(api.memory.buffer,offsets[1],n).set(iz);
    views[2].set(valid.map(i=>gapsMm[i]-minGap));
    api.elasticInfluence(n,offsets[0],offsets[1],h,E,maxX+1,offsets[4],offsets[3]);
    const prepareMs=performance.now()-started;
    function solve(forceN,options={}){
        const begin=performance.now(),toleranceMm=options.toleranceMm??1e-8,maxIterations=options.maxIterations??2000;
        if(!(forceN>0&&Number.isFinite(forceN)&&toleranceMm>0&&Number.isFinite(toleranceMm))||
            !Number.isInteger(maxIterations)||maxIterations<1||maxIterations>10000)throw Error('Invalid elastic load or solver tolerance.');
        api.elasticSolve(n,offsets[3],offsets[2],forceN,toleranceMm,maxIterations,offsets[5],offsets[6],offsets[7],offsets[8]);
        const [approach,forceResidualN,complementarityMm,iterations,converged,contactCount,strainEnergyNmm,minClearanceMm,maxForceN,loadSumN]=views[8];
        const forcesN=new Float64Array(gapsMm.length),pressuresMPa=new Float64Array(gapsMm.length);
        const displacementsMm=new Float64Array(gapsMm.length).fill(NaN),clearanceMm=new Float64Array(gapsMm.length).fill(Infinity);
        let boundaryLoadN=0,boundaryLoadedCells=0;
        for(let j=0;j<n;j++){
            const i=valid[j];forcesN[i]=views[5][j];pressuresMPa[i]=views[5][j]/(h*h);
            displacementsMm[i]=views[6][j];clearanceMm[i]=views[2][j]+views[6][j]-approach;
            if((ix[j]===0||ix[j]===maxX||iz[j]===0||iz[j]===maxZ)&&views[5][j]>1e-13*forceN){
                boundaryLoadN+=views[5][j];boundaryLoadedCells++;
            }
        }
        return {forcesN,pressuresMPa,displacementsMm,clearanceMm,approachMm:approach+minGap,
            elasticApproachMm:approach,forceResidualN,complementarityMm,iterations,converged:!!converged,
            contactCount,contactAreaMm2:contactCount*h*h,maxPressureMPa:maxForceN/(h*h),strainEnergyNmm,
            minClearanceMm,loadSumN,validCells:n,validIndices:Int32Array.from(valid),spacingMm:h,reducedModulusMPa:E,
            toleranceMm,prepareMs,solveMs:performance.now()-begin,workspaceBytes:end*8,
            boundaryLoadedCells,boundaryLoadN,boundaryLoadFraction:boundaryLoadN/forceN,
            model:'frictionless-uniform-square-halfspace-v1'};
    }
    return {solve,validCells:n,prepareMs,workspaceBytes:end*8};
}

export function solveElasticContact(input,compiled){
    return prepareElasticContact(input,compiled).solve(input.forceN,input);
}

/** Two deformable isotropic half-spaces; MPa in, MPa out. */
export function reducedElasticModulus(E1,nu1,E2,nu2){
    if(![E1,E2].every(x=>x>0&&Number.isFinite(x))||![nu1,nu2].every(x=>Number.isFinite(x)&&x>-1&&x<.5))
        throw Error('Elastic moduli must be positive and Poisson ratios between -1 and 0.5.');
    return 1/((1-nu1*nu1)/E1+(1-nu2*nu2)/E2);
}

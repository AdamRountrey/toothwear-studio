// The stage 11 pressure, slip and rupture model, shared with the reference experiment.
import {buildNeighborPinchBridges} from './reducedFoodConnectivity.mjs';
function newInstance(compiled){
    let instance;
    const env={expm1:Math.expm1,log1p:Math.log1p,sin:Math.sin,cos:Math.cos,atan2:Math.atan2,memset(destination,value,count){
        new Uint8Array(instance.exports.memory.buffer,destination,count).fill(value);
        return destination;
    }};
    instance=new WebAssembly.Instance(compiled,{env});
    return instance.exports;
}
function popcount(mask){return (mask&1)+((mask>>1)&1)+((mask>>2)&1);}
const SIN=c=>Math.sqrt(Math.max(0,1-c*c));

/** Pack pose-independent inputs. This must run again on updated contact caps.
 * rigid-retained is API-only: an incompressible food-residue constraint for
 * diagnosing missing lateral flow. It can select extremely high food pressure
 * and must not be presented as a calibrated leaf cutting/expulsion model. */
export function prepareReducedModel(geometry,options,compiled){
    const {sites,patchColumns,grid,material,setup}=geometry;
    const foodLaw=options.foodLaw??'connected',effective=foodLaw==='effective';
    if(!['connected','effective'].includes(foodLaw))throw Error('Unknown local food law.');
    const effectiveWork=material.effectiveReleaseWorkMPa??.08;
    if(effective){
        const E=material.compressionModulusMPa,P=material.crushYieldMPa;
        if(!(Number.isFinite(E)&&Number.isFinite(P)&&E>0&&P>0&&P<E&&Number.isFinite(effectiveWork)&&effectiveWork>P*P/(2*E)&&effectiveWork<=P/2))
            throw Error('Effective food work density must exceed the elastic peak energy and release support before the tooth gap closes.');
        if(options.contactMode&&options.contactMode!=='penalty')throw Error('The effective food prototype currently uses the original direct tooth contact law.');
    }
    const contactMode=options.contactMode??'penalty',rigid=contactMode!=='penalty',retained=contactMode==='rigid-retained';
    if(!['penalty','rigid','rigid-retained'].includes(contactMode))throw Error('Unknown tooth contact mode.');
    const transportMode=options.transportMode??'retained';
    if(!['retained','legacy'].includes(transportMode))throw Error('Unknown food transport mode.');
    // Fracture severs tensile connectivity; it does not remove material. The
    // old damage/slip coverage decay has no destination or transported volume
    // and remains available only as an explicit historical comparison.
    const allowCoverageLoss=!effective&&transportMode==='legacy'&&!options.lockCoverage;
    const initialReferenceVolumeMm3=sites.reduce((volume,{node,projectedAreaMm2})=>
        volume+projectedAreaMm2*node.total,0);
    const spanMm=options.spanMm??3, stride=Math.max(1,Math.round(spanMm/geometry.spacing));
    const start=geometry.initialClosureMm, limit=geometry.checkThroughMm;
    const siteForCell=new Int32Array(grid.nx*grid.nz).fill(-1);
    const packedIndex=new Int32Array(sites.length).fill(-1);
    const packedSites=[], cells=[],strips=[],direct=[],directCells=[];
    const neighbor=!effective&&options.connectivity==='neighbor';
    const bridgeCandidates=neighbor?buildNeighborPinchBridges(geometry):[];
    const stiffness=setup.stiffnessNPerMm3, E=material.compressionModulusMPa;
    sites.forEach(({node},i)=>{siteForCell[node.cell]=i;});
    function pack(i){
        if(packedIndex[i]>=0)return packedIndex[i];
        const site=sites[i],{node:n,projectedAreaMm2:area}=site;
        // Only packed sites can use this metric. Preserve the exact boundary
        // query while avoiding it for inactive portions of a fresh leaf.
        if(allowCoverageLoss&&site.exitDistanceMm<0)site.exitDistanceMm=geometry.exitDistanceAt(site.node.x,site.node.z);
        const exitDistanceMm=allowCoverageLoss?site.exitDistanceMm:geometry.spacing;
        const cu=n.upperCos,cl=n.lowerCos,t=n.total;
        const complianceU=t/(2*E)+(rigid||effective?0:1/(2*stiffness*cu));
        const complianceL=t/(2*E)+(rigid||effective?0:1/(2*stiffness*cl));
        const meanStiffness=2*stiffness/(1/cu+1/cl);
        const shear=E/2.6*area/(t*.5);
        packedSites.push((n.hi-n.lo)/n.metric,n.metric,t,area,n.r,cu,cl,SIN(cu),SIN(cl),
            1/(complianceU+complianceL),meanStiffness,complianceU/(complianceU+complianceL),
            shear/(cu*cu),shear/(cl*cl),Math.max(geometry.spacing/2,exitDistanceMm),-1);
        cells.push(n.cell);
        return packedIndex[i]=cells.length-1;
    }
    function connect(ui,li,span,initialHeight){
        const upper=sites[ui].node,lower=sites[li].node;
        // Maximum compulsory lift between lower and upper obstacles at these
        // endpoints after the common finite-thickness leaf stack fits around them.
        const gap=upper.hi-lower.lo-(upper.total+lower.total)*.5;
        if(!(lower.metric*limit-gap>Math.max(0,initialHeight)))return;
        const shared=popcount(upper.mask&lower.mask);
        const thickness=shared*geometry.feed.leaves[0].thickness;
        const area=Math.min(sites[ui].projectedAreaMm2/upper.cosPlane,sites[li].projectedAreaMm2/lower.cosPlane);
        strips.push(pack(ui),pack(li),gap,Math.abs(initialHeight),span,
            thickness*area/span,upper.upperCos,lower.lowerCos,SIN(upper.upperCos),SIN(lower.lowerCos),
            area,thickness/2,lower.r,lower.metric);
    }
    // Material directions are sampled in both chart axes. The cross section
    // A*t/L accounts for overlapping nonlocal strips. All samples receive
    // fractional tributary width, preserving the tensile modulus at this span.
    for(let i=0;i<sites.length;i++){
        const n=sites[i].node;
        if(n.hi-n.lo < n.metric*limit+n.total)pack(i);
        for(let axis=0;axis<2;axis++){
            // The new mode uses certified along-row ribbons. Retaining the
            // old transverse shortcuts would reintroduce unchecked crossings.
            if(neighbor||effective)continue;
            const next=axis===0?n.cell+stride:n.cell+grid.nx*stride;
            if((axis===0 && n.cell%grid.nx+stride>=grid.nx)||next>=siteForCell.length)continue;
            const j=siteForCell[next];if(j<0)continue;
            const other=sites[j].node;if(!(other.mask&n.mask))continue;
            const span=Math.hypot(other.x-n.x,other.z-n.z);
            const hu=Math.max(n.lo+n.metric*start+n.total/2,Math.min(n.hi-n.total/2,0));
            const hv=Math.max(other.lo+other.metric*start+other.total/2,Math.min(other.hi-other.total/2,0));
            connect(i,j,span,hv-hu);
            connect(j,i,span,hu-hv);
        }
    }
    for(const p of patchColumns){
        if(p.freeGapArc>limit)continue;
        const index=siteForCell[p.cell], s=index<0?-1:pack(index);
        if(s>=0)packedSites[16*s+15]=directCells.length;
        direct.push(s,p.freeGapArc,p.tangentialRate,p.normalRate,p.area,p.lever);
        directCells.push(p.cell);
    }
    const directForCell=new Map(directCells.map((cell,i)=>[cell,i]));
    const bridges=[],portals=[],grips=[],bridgeRouteOffsets=[0];
    for(const b of bridgeCandidates){
        const path=portals.length/7;
        for(const i of b.pathSiteIndices){
            const p=sites[i].node;
            portals.push(p.referenceArc+p.lo/p.metric,p.referenceArc+p.hi/p.metric,p.referenceArc,
                p.r,p.metric,directForCell.get(p.cell)??-1,pack(i));
        }
        function grip(indices,share){
            const first=grips.length/2;
            for(const i of indices)grips.push(pack(i),share/popcount(sites[i].node.mask));
            return first;
        }
        const ga=grip(b.firstGripSiteIndices,b.firstGripShare),gb=grip(b.secondGripSiteIndices,b.secondGripShare);
        bridges.push(pack(b.upperSiteIndex),pack(b.lowerSiteIndex),path,b.pathSiteIndices.length,
            ga,b.firstGripSiteIndices.length,gb,b.secondGripSiteIndices.length,
            geometry.feed.leaves[0].thickness*b.widthMm,geometry.feed.leaves[0].thickness,sites[b.upperSiteIndex].node.z);
        bridgeRouteOffsets.push(bridgeRouteOffsets.at(-1)+3*(b.pathSiteIndices.length+1));
    }
    const wasm=newInstance(compiled), n=cells.length,m=strips.length/14,d=direct.length/6;
    const nb=bridges.length/11;
    const mat=[E,material.crushYieldMPa,material.crushHardeningMPa,material.maxPlasticStrain,
        material.minimumThicknessFraction,material.membraneModulusMPa,material.tearStrengthMPa,
        material.tearEnergyNPerMm,options.friction??.25,stiffness,allowCoverageLoss?1:0,
        geometry.referenceRadius,geometry.initialOpening??0,geometry.spacing,retained?2:rigid?1:0,effective?1:0,effectiveWork];
    const localStride=wasm.localResultDoubles();
    const arrays=[packedSites,n*8,strips,m*7,direct,d,mat,n+2*d,37,bridges,nb*12,portals,grips,bridgeRouteOffsets.at(-1),n,n*4,n*localStride,nb*3,m*3,nb,d,8,n];
    const startDouble=Number(wasm.__heap_base.value)/8;
    let end=startDouble;
    const offsets=arrays.map(data=>{const base=end;end+=typeof data==="number"?data:data.length;return base;});
    const pages=Math.ceil((8*end-wasm.memory.buffer.byteLength)/65536);
    if(pages>0)wasm.memory.grow(pages);
    const mem=new Float64Array(wasm.memory.buffer);
    const views=offsets.map((offset,i)=>mem.subarray(offset,offset+(typeof arrays[i]==="number"?arrays[i]:arrays[i].length)));
    for(let i=0;i<arrays.length;i++)if(typeof arrays[i]!=="number")views[i].set(arrays[i]);
    return {wasm,n,m,d,nb,views,offsets:offsets.map(o=>o*8),cells,directCells,start,limit,neighbor,bridgeRouteOffsets,localStride,contactMode,
        lockCoverage:!allowCoverageLoss,transportMode,initialReferenceVolumeMm3,foodLaw,effectiveWork,
        target:setup.torqueNm,spanMm:stride*geometry.spacing,referenceRadius:geometry.referenceRadius};
}

export function runReducedBite(prepared,options={}){
    const {wasm,n,m,d,nb,views,offsets,cells,directCells,start,limit,target}=prepared;
    const rigid=prepared.contactMode!=='penalty',retained=prepared.contactMode==='rigid-retained',contactTolerance=1e-9;
    const stepMm=options.stepMm??.1;
    if(!(Number.isFinite(stepMm)&&stepMm>0))throw Error("stepMm must be positive");
    const [,history,strips,stripHistory,,directWear,,,totals]=views;
    history.fill(0);stripHistory.fill(0);directWear.fill(0);views[10].fill(0);views[15].fill(0);views[17].fill(0);views[18].fill(0);
    for(let i=0;i<n;i++)history[8*i+1]=1;
    const trace=[];
    let escaped=0;
    let separationRelaxationWorkNmm=0;
    const energy={contactWorkNmm:0,plasticNmm:0,frictionNmm:0,releasedNmm:0,geometryWorkNmm:0,
        storedNmm:0,residualNmm:0,maxEquilibriumResidualN:0,fallbacks:0};
    const bridgeEnergy={storedNmm:0,fractureNmm:0,releaseNmm:0,extensionWorkNmm:0,complianceWorkNmm:0,residualNmm:0};
    let rigidContact,foodPackingContact;
    views[22].fill(0);
    function rigidBounds(){
        wasm.rigidLimits(n,offsets[0],offsets[1],d,offsets[4],views[6][4],offsets[21]);
        return {tooth:views[21][0],food:views[21][1]};
    }
    function rigidDiagnostic(q,moment){
        const bounds=rigidBounds();
        wasm.rigidReactions(d,offsets[4],offsets[1],q,moment,contactTolerance,offsets[20],offsets[21]);
        const [activeAreaMm2,peakPressureMPa,reactionN,torqueNmm,contactCount,maxToothOverlapMm]=views[21];
        const reactions=[];
        for(let i=0;i<d;i++)if(views[20][i]>0){
            const index=views[4][6*i],exposed=index<0?1:1-history[8*index+1];
            reactions.push({cell:directCells[i],forceN:views[20][i],areaMm2:views[4][6*i+4]*exposed,leverMm:views[4][6*i+5]});
        }
        return {closureLimitMm:bounds.tooth,foodPackingLimitMm:bounds.food,activeAreaMm2,peakPressureMPa,reactionN,
            torqueNm:torqueNmm/1000,torqueResidualNm:(moment-torqueNmm)/1000,contactCount,maxToothOverlapMm,reactions,
            loadSharing:'minimum-area-weighted-squared-pressure',contactToleranceMm:contactTolerance};
    }
    function packedFoodDiagnostic(q,moment){
        wasm.rigidFoodReactions(n,offsets[0],offsets[1],q,views[6][4],moment,contactTolerance,offsets[22],offsets[21]);
        const [activeProjectedAreaMm2,peakProjectedPressureMPa,upperReactionN,lowerReactionN,torqueNmm,contactCount,projectedReactionN]=views[21];
        const reactions=[];
        for(let i=0;i<n;i++)if(views[22][i]>0){
            const a=views[0],j=16*i,area=a[j+3]*history[8*i+1],p=views[22][i];
            reactions.push({cell:cells[i],upperForceN:p*area/a[j+5],lowerForceN:p*area/a[j+6],projectedPressureMPa:p,projectedAreaMm2:area,leverMm:a[j+4]});
        }
        return {closureLimitMm:q,activeProjectedAreaMm2,peakProjectedPressureMPa,upperReactionN,lowerReactionN,
            torqueNm:torqueNmm/1000,torqueResidualNm:(moment-torqueNmm)/1000,contactCount,projectedReactionN,reactions,
            model:'incompressible-retained-food-constraint'};
    }
    // Capture is opt-in. Normal repeated bites only retain their scalar trace.
    const capture=options.capture;
    const captureStride=capture?Math.max(1,Math.ceil((2*(limit-start)/stepMm+3)/(Math.max(8,capture.maxFrames??48)-4))):0;
    const captureState=capture?{sites:views[0],history,strips,stripHistory,directWear,damage:views[7],cells,n,m,foodLaw:prepared.foodLaw,
        bridges:views[9],bridgeHistory:views[10],nb,bridgeRoutes:views[13],bridgeRouteOffsets:prepared.bridgeRouteOffsets,
        localState:views[15],localContact:views[16],localContactStride:prepared.localStride,
        bridgeFracture:views[17],stripFracture:views[18],bridgeRouteCounts:views[19],foodConstraintPressures:views[22]}:undefined;
    let lastCaptured;
    // Accepted closing steps dominate. Evaluate their proposed histories once,
    // then roll back only the step that overshoots the torque limit. Scratch
    // pressure/damage arrays are regenerated by evaluate(); preview capture
    // happens only after acceptance, never on a discarded candidate.
    const transactional=[history,stripHistory,directWear,views[10],views[15],views[17],views[18]];
    const checkpoint=transactional.map(values=>new Float64Array(values.length));
    function save(){for(let i=0;i<transactional.length;i++)checkpoint[i].set(transactional[i]);}
    function restore(){for(let i=0;i<transactional.length;i++)transactional[i].set(checkpoint[i]);}
    function captureFrame(force=false){
        const point=trace.at(-1);
        if(capture&&point!==lastCaptured&&(force||(trace.length-1)%captureStride===0)){
            capture.onFrame(point,captureState);lastCaptured=point;
        }
    }
    function evaluate(from,to,commit){
        wasm.captureExposure(n,d,offsets[4],offsets[1],offsets[7]);
        wasm.advance(n,offsets[0],offsets[1],m,offsets[2],offsets[3],d,offsets[4],offsets[5],offsets[6],offsets[7],from,to,commit?1:0,offsets[8],
            nb,offsets[9],offsets[10],offsets[11],offsets[12],offsets[13],offsets[14],offsets[15],offsets[16],offsets[17],offsets[18],offsets[19]);
        if(totals[30]>0)throw Error("Food routing geometry could not be represented. No failed route was converted into tearing or food loss.");
        if(totals[32]>0)throw Error("Invalid tensile fracture history in the food model.");
        if(totals[23]>0)return NaN;
        return (totals[2]+totals[3]+totals[4]+totals[5])/1000;
    }
    function record(to,phase){
        const [upperFoodN,lowerFoodN,local,strip,friction,direct,directN,broken,softened,flow,lowerProjected,upperProjected,maxDamage,upperDoseNmm,lowerDoseNmm]=totals;
        const torqueNm=(local+strip+friction+direct)/1000;
        energy.contactWorkNmm+=totals[19];energy.plasticNmm+=totals[16];energy.frictionNmm+=totals[17];
        energy.releasedNmm+=totals[18];energy.geometryWorkNmm+=totals[20];energy.storedNmm=totals[15];
        // Fresh food begins with zero stored energy. Any initially imposed
        // preload is included in the first local contact-work increment.
        energy.residualNmm=energy.contactWorkNmm-energy.storedNmm-energy.plasticNmm-energy.frictionNmm-energy.releasedNmm;
        energy.maxEquilibriumResidualN=Math.max(energy.maxEquilibriumResidualN,totals[21]);energy.fallbacks+=totals[22];
        bridgeEnergy.storedNmm=totals[24];bridgeEnergy.fractureNmm+=totals[25];bridgeEnergy.releaseNmm+=totals[26];
        bridgeEnergy.extensionWorkNmm+=totals[27];bridgeEnergy.complianceWorkNmm+=totals[28];
        bridgeEnergy.residualNmm=bridgeEnergy.extensionWorkNmm+bridgeEnergy.complianceWorkNmm-
            bridgeEnergy.storedNmm-bridgeEnergy.fractureNmm-bridgeEnergy.releaseNmm;
        escaped+=flow;
        separationRelaxationWorkNmm+=totals[36];
        let clearBridges=0,loadedBridges=0,tornBridges=0,pullThroughMm=0,peakBridgeN=0;
        for(let i=0;i<nb;i++){
            const h=views[10],j=12*i;
            if(!h[j+5]&&views[19][i]>=2)clearBridges++;
            if(h[j+4]>1e-10)loadedBridges++;
            if(h[j+3]>=1-1e-9)tornBridges++;
            pullThroughMm+=h[j+1];peakBridgeN=Math.max(peakBridgeN,h[j+4]);
        }
        trace.push({phase,closureMm:to,upperFoodN,lowerFoodN,torqueNm,directN,
            localTorqueNm:local/1000,stripTorqueNm:strip/1000,frictionTorqueNm:friction/1000,
            directTorqueNm:direct/1000,brokenStrips:broken,softeningStrips:softened,
            escapedMm3:escaped,upperProjectedN:upperProjected,lowerProjectedN:lowerProjected,maxDamage,upperDoseNmm,lowerDoseNmm,
            clearBridges,loadedBridges,tornBridges,pullThroughMm,peakBridgeN,localEnergy:{...energy},
            bridgeEnergy:{...bridgeEnergy},narrowRoutes:totals[31]});
        if(capture)captureFrame();
    }
    let position=start;
    if(rigid){
        const bounds=rigidBounds();
        if(start>Math.min(bounds.tooth,bounds.food)+contactTolerance)
            throw Error('Rigid diagnostic starts beyond tooth contact or retained-food packing.');
    }
    if(!Number.isFinite(evaluate(position,position,true)))throw Error("Food contact equilibrium failed at the starting pose.");
    if(totals[29]>0)throw Error("Food routing geometry is already overlapping at the starting pose.");
    if(rigid&&totals[34]>0)throw Error('Rigid diagnostic starts with a collapsed food half.');
    record(position,"closing");
    function trialStep(from,proposed){
        save();
        let next=proposed,torque=evaluate(from,next,true);
        // A rare branch transition on a steep/high-friction face is retried
        // from the same accepted state. Never silently use an unbalanced force.
        for(let attempt=0;!Number.isFinite(torque)&&attempt<16;attempt++){
            restore();next=(from+next)/2;torque=evaluate(from,next,true);
        }
        if(!Number.isFinite(torque)){restore();throw Error("Local food contact could not reach force balance after jaw-step refinement.");}
        // A declining effective-food force must not hide an earlier torque
        // crossing. The native path returns a sum of per-patch peak bounds.
        // Refine only when that bound could reach the requested torque and the
        // final state has already fallen below it; most low-load steps stay fast.
        if(prepared.foodLaw==='effective'&&next>from){
            for(let attempt=0;torque<target&&totals[35]>=target*1000&&next-from>1e-7&&attempt<24;attempt++){
                restore();next=(from+next)/2;torque=evaluate(from,next,true);
                if(!Number.isFinite(torque)){restore();throw Error('Effective food force-peak refinement failed.');}
            }
        }
        let routingLimit=totals[29]>0,partitionLimit=rigid&&totals[34]>0;
        if(routingLimit||partitionLimit){
            restore();
            if(next<from)throw Error("Food routing or internal partition cannot represent the reopening path; the last valid state was retained.");
            let lo=from,hi=next;
            while(hi-lo>1e-7){
                const mid=(lo+hi)/2;const load=evaluate(from,mid,false);
                if(totals[29]>0||(rigid&&totals[34]>0)||!Number.isFinite(load))hi=mid;else lo=mid;
            }
            next=lo;torque=evaluate(from,next,true);
        }
        // Before a new tensile softening/snap event, visit the last intact pose
        // so a force drop cannot conceal a torque-limit crossing. Distances
        // within 1e-7 mm of the envelope are accepted once, avoiding zero steps.
        if(next>from+1e-7&&totals[33]<1){
            restore();let lo=from,hi=next;
            while(hi-lo>1e-7){
                const mid=(lo+hi)/2,load=evaluate(from,mid,false);
                if(!Number.isFinite(load)||totals[33]<1)hi=mid;else lo=mid;
            }
            if(lo>from+1e-7){next=lo;routingLimit=false;partitionLimit=false;}
            torque=evaluate(from,next,true);
        }
        // Refinement queries can encounter a different Coulomb branch from
        // the original successful trial. Recheck the state actually accepted,
        // including after route-limit and tensile-event refinement.
        if(!Number.isFinite(torque)){
            restore();throw Error("Local food contact failed after jaw-event refinement; the trial was discarded.");
        }
        return {next,torque,routingLimit,partitionLimit};
    }
    let stopReason="geometry-range";
    while(position<limit-1e-9){
        const bounds=rigid?rigidBounds():{tooth:Infinity,food:Infinity};
        let {next,torque,routingLimit,partitionLimit}=trialStep(position,Math.min(limit,position+stepMm,bounds.tooth,bounds.food));
        if(torque>=target){
            restore();
            let lo=position,hi=next;
            while(hi-lo>1e-7){
                const mid=(hi+lo)/2;
                const load=evaluate(position,mid,false);
                if(!Number.isFinite(load)||load>=target)hi=mid;else lo=mid;
            }
            next=hi;
            if(!Number.isFinite(evaluate(position,next,true))){
                restore();throw Error("Food contact equilibrium failed while locating the torque limit.");
            }
            record(next,"closing");position=next;stopReason="torque-limit";break;
        }
        record(next,"closing");position=next;
        if(partitionLimit){stopReason='food-partition-limit';break;}
        if(routingLimit){stopReason="routing-limit";break;}
        if(rigid&&position>=Math.min(bounds.tooth,bounds.food)-contactTolerance){
            // A completed escape event can remove the particular retained
            // food patch that imposed the pre-step packing bound.
            const acceptedBounds=rigidBounds();
            if(position<Math.min(acceptedBounds.tooth,acceptedBounds.food)-contactTolerance)continue;
            if(acceptedBounds.food<acceptedBounds.tooth){
                if(!retained){stopReason='food-packing-limit';break;}
                foodPackingContact=packedFoodDiagnostic(position,Math.max(0,(target-torque)*1000));
                if(!(foodPackingContact.contactCount>0)||Math.abs(foodPackingContact.torqueResidualNm)>1e-9*Math.max(1,target))
                    throw Error('Packed retained food could not support the residual hinge torque.');
                trace.push({...trace.at(-1),upperFoodN:trace.at(-1).upperFoodN+foodPackingContact.upperReactionN,
                    lowerFoodN:trace.at(-1).lowerFoodN+foodPackingContact.lowerReactionN,
                    upperProjectedN:trace.at(-1).upperProjectedN+foodPackingContact.projectedReactionN,
                    lowerProjectedN:trace.at(-1).lowerProjectedN+foodPackingContact.projectedReactionN,
                    localTorqueNm:trace.at(-1).localTorqueNm+foodPackingContact.torqueNm,
                    torqueNm:torque+foodPackingContact.torqueNm,upperDoseNmm:0,lowerDoseNmm:0,staticContact:true,staticFoodContact:true});
                if(capture)captureFrame(true);
                stopReason='food-packing-contact';break;
            }
            rigidContact=rigidDiagnostic(position,Math.max(0,(target-torque)*1000));
            if(!(rigidContact.contactCount>0)||Math.abs(rigidContact.torqueResidualNm)>1e-9*Math.max(1,target))
                throw Error('Rigid contact could not support the residual torque on exposed touching surfaces.');
            // Static loading at exactly the same angle has zero work and zero
            // sliding. Keep duplicate-q frames so independent work integration
            // cannot smear the reaction over the preceding moving jaw step.
            trace.push({...trace.at(-1),directN:rigidContact.reactionN,directTorqueNm:rigidContact.torqueNm,
                torqueNm:torque+rigidContact.torqueNm,upperDoseNmm:0,lowerDoseNmm:0,staticContact:true});
            if(capture)captureFrame(true);
            stopReason='rigid-contact';break;
        }
    }
    const stopClosureMm=position,atReversal=trace.at(-1);
    if(capture)captureFrame(true);
    if(rigid&&!rigidContact)rigidContact=rigidDiagnostic(position,0);
    if(stopReason==='rigid-contact'){
        trace.push({...atReversal,phase:'opening',directN:0,directTorqueNm:0,
            torqueNm:atReversal.torqueNm-atReversal.directTorqueNm,upperDoseNmm:0,lowerDoseNmm:0,staticContact:true});
        if(capture)captureFrame(true);
    }
    if(stopReason==='food-packing-contact'){
        views[22].fill(0);
        trace.push({...atReversal,phase:'opening',upperFoodN:atReversal.upperFoodN-foodPackingContact.upperReactionN,
            lowerFoodN:atReversal.lowerFoodN-foodPackingContact.lowerReactionN,
            upperProjectedN:atReversal.upperProjectedN-foodPackingContact.projectedReactionN,
            lowerProjectedN:atReversal.lowerProjectedN-foodPackingContact.projectedReactionN,
            localTorqueNm:atReversal.localTorqueNm-foodPackingContact.torqueNm,
            torqueNm:atReversal.torqueNm-foodPackingContact.torqueNm,upperDoseNmm:0,lowerDoseNmm:0,staticContact:true,staticFoodContact:true});
        if(capture)captureFrame(true);
    }
    while(position>start+1e-9){
        const {next}=trialStep(position,Math.max(start,position-stepMm));
        record(next,"opening");position=next;
    }
    if(capture)captureFrame(true);
    const rows={upper:{doseNmm:0,nativeDose:new Map()},lower:{doseNmm:0,nativeDose:new Map()}};
    function add(row,cell,dose){
        if(dose>0){
            rows[row].doseNmm+=dose;
            rows[row].nativeDose.set(cell,(rows[row].nativeDose.get(cell)??0)+dose);
        }
    }
    for(let i=0;i<n;i++){
        add("upper",cells[i],history[8*i+4]);add("lower",cells[i],history[8*i+5]);
    }
    for(let i=0;i<m;i++){
        add("upper",cells[strips[14*i]],stripHistory[7*i+3]);
        add("lower",cells[strips[14*i+1]],stripHistory[7*i+4]);
    }
    const directRecession=[];
    for(let i=0;i<d;i++)if(directWear[i]>0)directRecession.push({cell:directCells[i],gapRecessionArc:directWear[i]});
    // Include untouched, unpacked sampled food in the coverage-volume ledger.
    // This is not a full transport mass balance: ribbon payout has no supply
    // ledger. Compaction changes physical volume, not sampled reference volume.
    let removedReferenceVolumeMm3=0,ribbonPayoutMm=0;
    for(let i=0;i<n;i++)removedReferenceVolumeMm3+=views[0][16*i+2]*views[0][16*i+3]*(1-history[8*i+1]);
    for(let i=0;i<nb;i++)ribbonPayoutMm+=views[10][12*i+1];
    const transport={mode:prepared.transportMode,initialReferenceVolumeMm3:prepared.initialReferenceVolumeMm3,
        volumeInterpretation:prepared.foodLaw==='effective'?'effective-support-equivalent':'sampled-reference-coverage',
        retainedReferenceVolumeMm3:prepared.initialReferenceVolumeMm3-removedReferenceVolumeMm3,
        escapedReferenceVolumeMm3:escaped,massResidualMm3:removedReferenceVolumeMm3-escaped,
        movedReferenceVolumeMm3:0,reservoirReferenceVolumeMm3:0,events:[],ribbonPayoutMm,
        // Existing bridge payout changes the gauge length without moving the
        // material field. Accounting for that supply needs in-plane transport.
        ribbonPayoutHasMaterialLedger:false,
        escapeModel:prepared.transportMode==='legacy'?'uncertified-coverage-removal':'no-material-removal'};
    const effectiveFood=prepared.foodLaw==='effective'?{
        model:'local-compression-contact-release',releaseWorkDensityMPa:prepared.effectiveWork,
        releasedEquivalentReferenceVolumeMm3:removedReferenceVolumeMm3,
        retainedEquivalentReferenceVolumeMm3:prepared.initialReferenceVolumeMm3-removedReferenceVolumeMm3,
        initialSampledReferenceVolumeMm3:prepared.initialReferenceVolumeMm3,
        contactReleaseWorkNmm:energy.releasedNmm-separationRelaxationWorkNmm,separationRelaxationWorkNmm,frictionWorkNmm:energy.frictionNmm,
        contactWorkNmm:energy.contactWorkNmm,storedNmm:energy.storedNmm,balanceResidualNmm:energy.residualNmm,
        representation:'Damage is lost load-bearing contact support. Its equivalent reference volume is assigned to an assumed off-contact reservoir, not a measured fragment mass, resolved trajectory or certified escape.'}:undefined;
    if(effectiveFood){
        transport.reservoirReferenceVolumeMm3=removedReferenceVolumeMm3;
        transport.massResidualMm3=0;
        transport.escapeModel='effective-contact-release';
    }
    return {trace,rows,stopClosureMm,directRecession,diagnostics:{atReversal,
        lockCoverage:prepared.lockCoverage,stopReason,stripSpanMm:prepared.spanMm,contactMode:prepared.contactMode,rigidContact,foodPackingContact,
        maxToothOverlapMm:rigidContact?.maxToothOverlapMm,
        targetTorqueNm:target,unmetTorqueNm:Math.max(0,target-atReversal.torqueNm),
        potentialStrips:m,neighborBridges:nb,connectivity:prepared.neighbor?'neighbor':'local',
        materialSites:n,directPairs:d,escapedMm3:escaped,foodLaw:prepared.foodLaw,effectiveFood,transport,stepMm,localEnergy:{...energy},bridgeEnergy:{...bridgeEnergy}}};
}

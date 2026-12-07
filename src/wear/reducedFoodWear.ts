import type {WearState,Interval,WearColumn} from "./engine";
type Row="upper"|"lower";
export interface DirectRecession {cell:number;gapRecessionArc:number}
export interface FoodExposure {cell:number;upperDoseNmm:number;lowerDoseNmm:number}
export interface BiteWearTargets {
  /** The input is immutable during a bite; new geometry receives a new identity. */
  readonly state:WearState;
  readonly upper:Int32Array;
  readonly lower:Int32Array;
}
export interface WearVolumeSummary {
  requestedMm3:number;
  removedMm3:number;
  clippedMm3:number;
  changedCells:number;
  exhaustedCaps:number;
}

/** Remember the exposed material faces that actually received this bite's dose.
 * A dose must never move through a void onto an uncontacted second interval. */
export function captureWearTargets(state:WearState):BiteWearTargets {
  if(state.patches)throw Error("Food-carrier wear feedback currently requires unsplit hinge columns");
  const upper=new Int32Array(state.columns.length).fill(-1),lower=new Int32Array(state.columns.length).fill(-1);
  for(let cell=0;cell<state.columns.length;cell++){
    const c=state.columns[cell],u=c.upper[c.upperStart],l=c.lower[c.lowerEnd];
    if(u&&u.max>u.min)upper[cell]=c.upperStart;
    if(l&&l.max>l.min)lower[cell]=c.lowerEnd;
  }
  return {state,upper,lower};
}

const volumeSummary=():WearVolumeSummary=>({requestedMm3:0,removedMm3:0,clippedMm3:0,changedCells:0,exhaustedCaps:0});
function finiteNonnegative(n:number,label:string){
  if(!Number.isFinite(n)||n<0)throw Error(`${label} must be finite and nonnegative`);
}
function validCell(state:WearState,cell:number){
  if(!Number.isSafeInteger(cell)||cell<0||cell>=state.columns.length)throw Error("Wear cell is outside the tooth grid");
}
function add(map:Map<number,number>,cell:number,value:number){
  const total=(map.get(cell)??0)+value;
  if(!Number.isFinite(total))throw Error("Accumulated wear request overflowed");
  map.set(cell,total);
}

/** Apply one completed bite to actual tooth material, with copy-on-write
 * columns. Volumetric Archard form: dV = K * integral(F_normal ds).
 * K has units mm²/N; it must be supplied explicitly and is NOT calibrated to
 * Camarasaurus. Both rows use the same K but their own measured food exposure.
 *
 * Direct gap recession is THIS BITE'S increment, not an already committed
 * cumulative amount. It is split equally between rows. Commit direct first,
 * then food onto the surviving portion of the SAME captured cap. Excess dose
 * is reported, never reassigned to a neighboring tooth or through a void.
 *
 * Caller must use result.state, clear its local direct-wear offset arrays,
 * and rebuild contact geometry before the next bite. A new state identity
 * intentionally prevents reuse of private slope/contact caches. */
export function applyBiteWearFeedback<T extends WearState>(state:T,targets:BiteWearTargets,
  input:{direct:readonly DirectRecession[];food:readonly FoodExposure[]},coefficientMm2PerN:number){
  if(targets.state!==state)throw Error("Wear targets belong to a different geometry snapshot");
  if(state.patches)throw Error("Food-carrier wear feedback currently requires unsplit hinge columns");
  finiteNonnegative(coefficientMm2PerN,"Food wear coefficient");
  const direct=new Map<number,number>(),food={upper:new Map<number,number>(),lower:new Map<number,number>()};
  for(const item of input.direct){
    validCell(state,item.cell);finiteNonnegative(item.gapRecessionArc,"Direct gap recession");
    const scale=state.columns[item.cell].volumePerTravel??state.grid.spacing**2;
    if(!(Number.isFinite(scale)&&scale>0))throw Error("Invalid tooth-cell volume metric");
    add(direct,item.cell,item.gapRecessionArc*.5*scale);
  }
  for(const item of input.food){
    validCell(state,item.cell);finiteNonnegative(item.upperDoseNmm,"Upper food exposure");finiteNonnegative(item.lowerDoseNmm,"Lower food exposure");
    add(food.upper,item.cell,coefficientMm2PerN*item.upperDoseNmm);
    add(food.lower,item.cell,coefficientMm2PerN*item.lowerDoseNmm);
  }
  const perCell={direct:{upper:new Map<number,number>(),lower:new Map<number,number>()},food:{upper:new Map<number,number>(),lower:new Map<number,number>()}};
  const columns=state.columns.slice(),changed=new Set<number>(),edited=new Map<number,WearColumn>();
  const result={direct:{upper:volumeSummary(),lower:volumeSummary()},food:{upper:volumeSummary(),lower:volumeSummary()}};
  function mutable(cell:number){
    let c=edited.get(cell);
    if(!c){const old=columns[cell];c={...old,upper:old.upper.slice(),lower:old.lower.slice()};edited.set(cell,c);columns[cell]=c;}
    return c;
  }
  function remove(row:Row,requests:Map<number,number>,summary:WearVolumeSummary,foodWear:boolean){
    const upper=row==="upper";
    for(const [cell,requested]of requests){
      summary.requestedMm3+=requested;
      if(requested===0)continue;
      const target=targets[row][cell],before=columns[cell],active=upper?before.upperStart:before.lowerEnd;
      const cap=target>=0&&active===target?before[row][target]:undefined;
      if(!cap||cap.max<=cap.min){summary.clippedMm3+=requested;continue;}
      const metric=before.volumePerTravel??state.grid.spacing**2;
      if(!(Number.isFinite(metric)&&metric>0))throw Error("Invalid tooth-cell volume metric");
      const available=(cap.max-cap.min)*metric,desired=Math.min(requested,available);
      const endpoint=desired===available?(upper?cap.max:cap.min):(upper?Math.min(cap.max,cap.min+desired/metric):Math.max(cap.min,cap.max-desired/metric));
      const travel=upper?endpoint-cap.min:cap.max-endpoint,removed=travel*metric;
      summary.clippedMm3+=Math.max(0,requested-removed);
      if(!(removed>0))continue;
      perCell[foodWear?"food":"direct"][row].set(cell,removed);
      const c=mutable(cell),copy:Interval=upper?{...cap,min:endpoint}:{...cap,max:endpoint};
      if(foodWear){if(upper)copy.vegetationMin=true;else copy.vegetationMax=true;}
      c[row][target]=copy;summary.removedMm3+=removed;summary.changedCells++;changed.add(cell);
      if(copy.max===copy.min){
        summary.exhaustedCaps++;
        if(upper){while(c.upperStart<c.upper.length&&c.upper[c.upperStart].max<=c.upper[c.upperStart].min)c.upperStart++;}
        else{while(c.lowerEnd>=0&&c.lower[c.lowerEnd].max<=c.lower[c.lowerEnd].min)c.lowerEnd--;}
      }
    }
  }
  for(const row of ["upper","lower"] as const)remove(row,direct,result.direct[row],false);
  for(const row of ["upper","lower"] as const)remove(row,food[row],result.food[row],true);
  const upper=result.direct.upper.removedMm3+result.food.upper.removedMm3;
  const lower=result.direct.lower.removedMm3+result.food.lower.removedMm3;
  const next:T={...state,columns,removedUpperVolume:state.removedUpperVolume+upper,removedLowerVolume:state.removedLowerVolume+lower,
    waferUpperVolume:(state.waferUpperVolume??0)+result.food.upper.removedMm3,
    waferLowerVolume:(state.waferLowerVolume??0)+result.food.lower.removedMm3,
    slidingLoadLimited:false,slidingMaxDeflection:0};
  return {state:next,...result,perCell,changedCells:Uint32Array.from(changed),coefficientMm2PerN,
    coefficientStatus:"Experimental input; not a calibrated Camarasaurus wear coefficient"};
}

/** Row-specific erosion slopes in solver arc per radial/Z distance.
 * On a worn neighborhood use the connected CURRENT cap heights, with the
 * one-sided Godunov stencil for recession: upper.min grows; lower.max shrinks.
 * Opposite flanks of a proud cell must not cancel into a zero-slip normal, and
 * a pit must not erode faster merely because its walls are steep. This changes
 * the loaded abrasion calculation, never the heights without a wear dose.
 * Original scan normals supply unworn or unsupported directions only. Adding
 * a scan gradient to a finite-difference recession gradient leaves a residual
 * scan-curvature error even after the surviving surface has become flat.
 * Signs identify the selected flank; consumers use the slope magnitude. */
export function currentCapSlopes(state:WearState,row:Row,cell:number):[number,number]{
  const c=state.columns[cell],upper=row==="upper",cap=c?.[row][upper?c.upperStart:c.lowerEnd];
  if(!cap||cap.max<=cap.min)return [0,0];
  const source=upper?cap.initialMinSlope:cap.initialMaxSlope;
  const height=(v:Interval)=>upper?v.min:v.max;
  const worn=(v:Interval)=>upper?v.min!==v.initialMin:v.max!==v.initialMax;
  const own=height(cap),{nx,nz,spacing}=state.grid,x=cell%nx,z=Math.floor(cell/nx);
  const neighbor=(index:number)=>{
    const q=state.columns[index],other=q?.[row][upper?q.upperStart:q.lowerEnd];
    return other&&other.max>other.min&&other.min<cap.max&&other.max>cap.min?other:undefined;
  };
  const derivative=(negative:number,positive:number,axis:number)=>{
    const a=negative>=0?neighbor(negative):undefined,b=positive>=0?neighbor(positive):undefined;
    const measured=source?.[axis],hasMeasured=measured!==undefined&&Number.isFinite(measured);
    if((!a&&!b)||(!worn(cap)&&(!a||!worn(a))&&(!b||!worn(b)))){
      if(hasMeasured)return measured;
    }
    // Open material boundaries have only one resolved flank. Preserve that
    // measured one-sided inclination; treating the absent flank as a flat
    // continuation would create a wear-resistant rim on an inclined plane.
    if(a&&!b)return (own-height(a))/spacing;
    if(b&&!a)return (height(b)-own)/spacing;
    const sign=upper?1:-1;
    const rise=(v:Interval|undefined)=>v?Math.max(0,sign*(height(v)-own)):0;
    const minus=rise(a),plus=rise(b);
    if(minus===0&&plus===0)return 0;
    return minus>plus?-sign*minus/spacing:sign*plus/spacing;
  };
  return [derivative(x>0?cell-1:-1,x+1<nx?cell+1:-1,0),derivative(z>0?cell-nx:-1,z+1<nz?cell+nx:-1,1)];
}

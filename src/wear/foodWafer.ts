import type { WearState } from "./engine";
import type { HingeWearState } from "./hingeClosure";
import { CarriedWafer } from "./carriedWafer";
import { UpperTipTraceAudit, type UpperTipFrame } from "./upperTipPreview";
import type { FoodWaferPreview, FoodWaferPreviewPatch, WaferMotion, WaferPoint } from "./waferPreview";
export { sampleFoodWaferPreview, type FoodWaferPreview, type FoodWaferPreviewPatch, type FoodWaferPreviewSite, type WaferMotion } from "./waferPreview";

export const FOOD_WAFER_MODEL_VERSION = 3;

export const FOOD_WAFER_SOURCES = {
  leafCompression: "https://doi.org/10.1111/pce.14383",
  leafPuncture: "https://pmc.ncbi.nlm.nih.gov/articles/PMC2710173/",
  foodMastication: "https://doi.org/10.1098/rsif.2016.0399",
  enamelAbrasion: "https://doi.org/10.1098/rsif.2020.0613",
  fossilFacets: "https://doi.org/10.1007/s12542-016-0332-6",
};

/** Parameters use millimetres and newtons. The defaults are an exploratory
 * food scenario, without a calibration to an ingested Camarasaurus plant. */
export interface FoodWaferSettings {
  /** Omission preserves v1/v2 setup behavior. */
  motion?: WaferMotion;
  thickness: number;
  bridgeSpan: number;
  yieldPressure: number;
  /** Tooth recession per pressure times loaded slip, in MPa⁻¹. */
  abrasionCoefficient: number;
}
export const DEFAULT_FOOD_WAFER: FoodWaferSettings = {
  thickness: 2, bridgeSpan: 3, yieldPressure: 0.4, abrasionCoefficient: 0.0005,
};

export function validateFoodWafer(food: FoodWaferSettings): void {
  if(food?.motion!==undefined && food.motion!=="shared" && food.motion!=="lower-carried")
    throw new Error("Unknown food wafer motion.");
  if (!food || !Number.isFinite(food.thickness) || food.thickness <= 0 ||
      !Number.isFinite(food.bridgeSpan) || food.bridgeSpan < 0 ||
      !Number.isFinite(food.yieldPressure) || food.yieldPressure <= 0 ||
      !Number.isFinite(food.abrasionCoefficient) || food.abrasionCoefficient < 0 ||
      !(2 * food.yieldPressure / food.thickness > 0) || !Number.isFinite(2 * food.yieldPressure / food.thickness) ||
      !Number.isFinite(food.yieldPressure * food.abrasionCoefficient) ||
      !Number.isFinite(food.yieldPressure * food.abrasionCoefficient * food.thickness))
    throw new Error("Food thickness and yield pressure must be positive. Bridge span and abrasivity must be finite and nonnegative.");
}

export function sameFoodWafer(a?: FoodWaferSettings, b?: FoodWaferSettings): boolean {
  return a?.thickness === b?.thickness && a?.bridgeSpan === b?.bridgeSpan &&
    a?.yieldPressure === b?.yieldPressure && a?.abrasionCoefficient === b?.abrasionCoefficient &&
    (a?.motion ?? "shared")===(b?.motion ?? "shared");
}

interface Tap {
  x: number;
  z: number;
  offset: number;
  weight: number;
  /** Additional axial travel, in sheet thicknesses, to reach peripheral support. */
  penalty: number;
}
export interface WaferSupportPatch { center: number; sites: Uint16Array; inGrid:boolean }
export interface WaferSupportLayout {
  span: number;
  reach: number;
  taps: Tap[];
  patches: WaferSupportPatch[];
  cells: Int32Array;
  radius: Float64Array;
  depth: Float64Array;
  upper: Float64Array;
  lower: Float64Array;
  upperIndex: Int32Array;
  lowerIndex: Int32Array;
}
const layouts = new WeakMap<WearState, WaferSupportLayout>();

/** Sample a compact radial kernel about every sheet point. Taps have no
 * dependence on the grid-index phase. For a broad sheet, integrate its disk
 * on bounded concentric rings and interpolate each sample onto the cell
 * lattice. Ordinary crown settings integrate every cell in the disk. */
function supportKernel(span: number, spacing: number, nx: number, nz: number): Tap[] {
  const radius = span / (2 * spacing);
  if (radius <= 1) return [{x:0,z:0,offset:0,weight:1,penalty:0}];
  if (!Number.isSafeInteger(Math.ceil(radius)*(nx+1)+nx*nz))
    throw new Error("The wafer bridge span exceeds the coordinate precision of this grid.");
  const taps = new Map<string,Tap>();
  let total = 0;
  function add(x: number,z: number,w: number) {
    if (!w || Math.hypot(x,z) >= radius) return;
    total += w;
    const key=x+","+z, tap=taps.get(key);
    if (tap) tap.weight+=w;
    else taps.set(key,{x,z,offset:z*nx+x,weight:w,penalty:0});
  }
  const transition = Math.min(1, Math.max(0, (radius - 8)/2));
  const ringFraction = transition*transition*(3 - 2*transition);
  if (ringFraction < 1) {
    for (let z=-Math.floor(radius); z<=radius; z++) for (let x=-Math.floor(radius); x<=radius; x++) {
      const d2=(x*x+z*z)/(radius*radius);
      if (d2<1) add(x,z,(1-d2)**3);
    }
  }
  if (ringFraction > 0) {
    // Equal-area integration per annulus, with centrally symmetric azimuths.
    // Crossfade the quadratures over two cell widths as span grows.
    const rings=8;
    let factor = 1;
    if (ringFraction < 1) {
      let ringMass = .25;
      for (let r = 1; r <= rings; r++) ringMass += 2*r*(1-(r/(rings+.5))**2)**3;
      factor = total*ringFraction / ((1-ringFraction)*ringMass);
    }
    add(0,0,.25*factor);
    for (let r=1;r<=rings;r++) {
      const fraction=r/(rings+.5), samples=8*Math.ceil(r/2);
      const weight=factor*2*r*(1-fraction*fraction)**3/samples;
      for (let i=0;i<samples;i++) {
        const angle=2*Math.PI*(i+(r%2 ? .5 : 0))/samples;
        const x=radius*fraction*Math.cos(angle), z=radius*fraction*Math.sin(angle);
        const left=Math.floor(x), base=Math.floor(z), fx=x-left, fz=z-base;
        add(left,base,weight*(1-fx)*(1-fz)); add(left+1,base,weight*fx*(1-fz));
        add(left,base+1,weight*(1-fx)*fz); add(left+1,base+1,weight*fx*fz);
      }
    }
  }
  const peakWeight=Math.max(...[...taps.values()].map(t=>t.weight));
  for (const tap of taps.values()) {
    // A new vanishing tap must not displace the leading support height of
    // the whole patch. This radial cost tends to infinity at the kernel rim.
    tap.penalty=Math.cbrt(peakWeight/tap.weight)-1;
    tap.weight/=total;
  }
  return [...taps.values()];
}

type Extent = [number,number];
function unionWindows(windows: Extent[]): Extent[] {
  windows.sort((a,b)=>a[0]-b[0]);
  const merged: Extent[]=[];
  for (const w of windows) {
    const last=merged[merged.length-1];
    if (last && w[0]<=last[1]+1) last[1]=Math.max(last[1],w[1]);
    else merged.push(w);
  }
  return merged;
}

/** Include all sheet centers that could see actual upper material, even
 * outside the raster. Translating a crown towards a padded grid edge must
 * not discard part of its projected contact area. The union of translated
 * scanline intervals skips empty space even for a very wide ring stencil. */
function* sheetRows(taps: Tap[], columns: HingeWearState["columns"], nx: number, nz: number) {
  const rowBounds: (Extent | undefined)[] = [];
  let firstRow = nz, lastRow = -1;
  for (let z = 0; z < nz; z++) {
    let left = nx, right = -1;
    for (let x = 0; x < nx; x++) {
      if (columns[z*nx + x].upper.length) {
        if (x < left) left = x;
        right = x;
      }
    }
    if (right >= left) {
      rowBounds[z] = [left, right];
      firstRow = Math.min(firstRow, z);
      lastRow = z;
    }
  }
  if (lastRow < firstRow) return;
  // Stream one scanline at a time. Keeping all shifted intervals for a tall
  // narrow grid would allocate one array per tap per row before pruning.
  const zOffsets = new Set(taps.map(tap => tap.z));
  const bands = unionWindows([...zOffsets].map(dz => [firstRow-dz, lastRow-dz]));
  for (const [start,end] of bands) for (let z = start; z <= end; z++) {
    const windows: Extent[] = [];
    for (const tap of taps) {
      const bounds = rowBounds[z + tap.z];
      if (bounds) windows.push([bounds[0]-tap.x, bounds[1]-tap.x]);
    }
    if (windows.length) yield [z, unionWindows(windows)] as const;
  }
}

function supportLayout(state: HingeWearState, maxClosure: number, settings: FoodWaferSettings) {
  const {nx,nz,spacing}=state.grid, n=state.columns.length;
  const minMetric=(state.grid.originX+.5*spacing)/state.hinge.referenceRadius;
  const reach=maxClosure+settings.thickness/minMetric;
  if (!(minMetric>0) || !Number.isFinite(reach))
    throw new Error("The food thickness exceeds the representable closing range on this grid.");
  const old=layouts.get(state);
  if (old && old.span===settings.bridgeSpan && old.reach>=reach) return old;
  const taps=supportKernel(settings.bridgeSpan,spacing,nx,nz);
  const hi=new Float64Array(n), lo=new Float64Array(n), used=new Uint8Array(n);
  for (let i=0;i<n;i++) {
    const c=state.columns[i];
    hi[i]=c.upper[0]?.initialMin ?? Infinity;
    lo[i]=c.lower[c.lower.length-1]?.initialMax ?? -Infinity;
  }
  const patches: WaferSupportPatch[]=[], active: number[]=[];
  let layoutBytes=0;
  const windows=sheetRows(taps,state.columns,nx,nz);
  for (const [z,ranges] of windows) for (const [left,right] of ranges) for (let x=left;x<=right;x++) {
    const center=z*nx+x;
    const sites: number[]=[];
    let upperMin=Infinity, lowerMax=-Infinity;
    for (let i=0;i<taps.length;i++) {
      const t=taps[i], xx=x+t.x, zz=z+t.z;
      if (xx<0 || xx>=nx || zz<0 || zz>=nz) continue;
      const cell=center+t.offset;
      if (hi[cell]===Infinity && lo[cell]===-Infinity) continue;
      upperMin=Math.min(upperMin,hi[cell]); lowerMax=Math.max(lowerMax,lo[cell]);
      sites.push(i);
    }
    if (upperMin-lowerMax>reach) continue;
    layoutBytes+=192+2*sites.length;
    if (layoutBytes>128*1024**2)
      throw new Error("The wafer footprint exceeds the 128 MiB support cache budget. Reduce bridge span or use a coarser grid.");
    patches.push({center,sites:Uint16Array.from(sites),inGrid:x>=0&&z>=0&&x<nx&&z<nz});
    for (const i of sites) {
      const cell=center+taps[i].offset;
      if (!used[cell]) {used[cell]=1; active.push(cell);}
    }
  }
  const layout={span:settings.bridgeSpan,reach,taps,patches,cells:Int32Array.from(active),
    radius:new Float64Array(n),depth:new Float64Array(n),upper:hi,lower:lo,upperIndex:new Int32Array(n),lowerIndex:new Int32Array(n)};
  layouts.set(state,layout);
  return layout;
}

interface Link {
  patch: WaferSupportPatch;
  upperTip: number;
  lowerTip: number;
  upperArea: number;
  lowerArea: number;
  area: number;
  start: number;
  half: number;
  metric: number;
}

/** Only material close enough to the crown's leading surface can bear food
 * pressure. The weight and its first derivative vanish at the support depth. */
function axialWeight(distance: number, inverseDepth: number): number {
  if (distance<=0) return 1;
  const t=distance*inverseDepth;
  if (t>=1) return 0;
  const q=1-t*t;
  return q*q;
}

/** The complete sheet's resisting moment is a continuous, piecewise linear
 * function of closure (elastic loading, post-yield softening, local release).
 * Precompute its knots once per bite. Range extrema allow the combined spring
 * solver to find a torque peak even between two subthreshold endpoints. */
class WaferMoment {
  readonly knots: number[] = [0];
  readonly moment: number[] = [0];
  readonly slope: number[] = [0];
  private readonly size: number;
  private readonly peaks: Float64Array;
  private readonly minima: Float64Array;

  constructor(events: {pose: number; change: number}[]) {
    events.sort((a, b) => a.pose - b.pose);
    let x = 0, y = 0, m = 0;
    for (let i = 0; i < events.length;) {
      const pose = events[i].pose;
      y = Math.max(0, y + m * (pose - x));
      do { m += events[i++].change; } while (i < events.length && events[i].pose === pose);
      if (pose === 0) this.slope[0] = m;
      else { this.knots.push(pose); this.moment.push(y); this.slope.push(m); }
      x = pose;
    }
    this.slope[this.slope.length - 1] = 0;
    this.moment[this.moment.length - 1] = 0; // All links have torn beyond this event.
    let n = 1;
    while (n < this.knots.length) n *= 2;
    this.size = n;
    this.peaks = new Float64Array(2*n);
    this.minima = new Float64Array(2*n);
    this.minima.fill(Infinity);
    this.peaks.set(this.moment,n); this.minima.set(this.slope,n);
    for (let i = n - 1; i > 0; i--) {
      this.peaks[i] = Math.max(this.peaks[2*i], this.peaks[2*i+1]);
      this.minima[i] = Math.min(this.minima[2*i], this.minima[2*i+1]);
    }
  }
  private segment(x: number) {
    let lo = 0, hi = this.knots.length;
    while (hi-lo>1) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.knots[mid] <= x) lo = mid; else hi = mid;
    }
    return lo;
  }
  firstKnotAtTarget(left: number, right: number, target: number, load: (pose: number) => number) {
    for (let i = this.segment(left) + 1; i < this.knots.length && this.knots[i] < right; i++) {
      const closure = this.knots[i], total = load(closure);
      if (total >= target) return { closure, total };
    }
    return undefined;
  }
  sample(x: number, left: number, bounds: boolean) {
    const end = this.segment(x);
    const total = Math.max(0, this.moment[end] + this.slope[end] * (x - this.knots[end]));
    let maximum = total, minimumDerivative = this.slope[end];
    if (bounds && left < x) {
      const start = this.segment(left);
      maximum = Math.max(maximum, this.moment[start] + this.slope[start] * (left - this.knots[start]));
      minimumDerivative = Math.min(minimumDerivative,this.slope[start]);
      // Interior knots and their right derivatives.
      let lo = this.size + start + 1, hi = this.size + end + 1;
      while (lo < hi) {
        if (lo%2) { maximum = Math.max(maximum,this.peaks[lo]); minimumDerivative = Math.min(minimumDerivative,this.minima[lo++]); }
        if (hi%2) { --hi; maximum = Math.max(maximum,this.peaks[hi]); minimumDerivative = Math.min(minimumDerivative,this.minima[hi]); }
        lo = Math.floor(lo/2); hi = Math.floor(hi/2);
      }
    }
    return { total, maximum, derivative: this.slope[end], minimumDerivative };
  }
}

export class FoodWaferBite {
  readonly moment: WaferMoment;
  private readonly links: Link[] = [];
  private readonly layout: WaferSupportLayout;
  private readonly carried?:CarriedWafer;
  private readonly pressureSlope: number;
  constructor(private readonly state: HingeWearState, target: number, private readonly settings: FoodWaferSettings, stiffness: number,
    private readonly capturePreview=false) {
    const { columns, grid, hinge } = state;
    const layout = supportLayout(state, target, settings);
    this.layout = layout;
    const {taps,upper,lower,upperIndex,lowerIndex}=layout;
    this.pressureSlope=2*settings.yieldPressure/settings.thickness;
    const outerRadius=grid.originX+grid.nx*grid.spacing, area=grid.spacing**2;
    const areaMoment=area*columns.length*outerRadius;
    const maxDerivative=this.pressureSlope*areaMoment*outerRadius/hinge.referenceRadius;
    if (!Number.isFinite(4*maxDerivative/stiffness) || !Number.isFinite(4*maxDerivative) ||
        !Number.isFinite(settings.yieldPressure*areaMoment/stiffness))
      throw new Error("The wafer pressure, stiffness and hinge scale exceed the representable torque range.");
    for (const cell of layout.cells) {
      const radius=grid.originX+(cell%grid.nx+.5)*grid.spacing;
      layout.radius[cell]=radius; layout.depth[cell]=settings.thickness*hinge.referenceRadius/radius;
      const c=columns[cell]; upperIndex[cell]=c.upperStart; lowerIndex[cell]=c.lowerEnd;
      upper[cell]=c.upper[c.upperStart]?.min ?? Infinity;
      lower[cell]=c.lower[c.lowerEnd]?.max ?? -Infinity;
    }
    const events: {pose:number; change:number}[]=[];
    // A virtual patch owns one projected cell of sheet. Estimate leading
    // heights on both faces, then find their supported, area-weighted gap.
    if(settings.motion==="lower-carried") {
      this.carried=new CarriedWafer(state,layout,settings,target,events,axialWeight,capturePreview);
      this.moment=new WaferMoment(events);
      return;
    }
    for (const patch of layout.patches) {
      const {center,sites}=patch;
      let upperTip=Infinity, lowerTip=-Infinity;
      for (let i=0;i<sites.length;i++) {
        const t=taps[sites[i]], cell=center+t.offset, cost=t.penalty*layout.depth[cell];
        upperTip=Math.min(upperTip,upper[cell]+cost); lowerTip=Math.max(lowerTip,lower[cell]-cost);
      }
      if (!Number.isFinite(upperTip) || !Number.isFinite(lowerTip)) continue;
      let upperArea=0, lowerArea=0, upperHeight=0, lowerHeight=0, lever=0;
      for (let i=0;i<sites.length;i++) {
        const t=taps[sites[i]], cell=center+t.offset;
        const inverseDepth=1/layout.depth[cell];
        const upperWeight=t.weight*axialWeight(upper[cell]-upperTip,inverseDepth);
        const lowerWeight=t.weight*axialWeight(lowerTip-lower[cell],inverseDepth);
        if (upperWeight > 0) {
          upperArea += upperWeight;
          upperHeight += upperWeight * upper[cell];
        }
        if (lowerWeight > 0) {
          lowerArea += lowerWeight;
          lowerHeight += lowerWeight * lower[cell];
          lever += lowerWeight * layout.radius[cell];
        }
      }
      // The lesser of the two supported fractions caps the patch load.
      // Its moment acts through the weighted physical lower lever arm.
      const supported=Math.min(upperArea,lowerArea);
      if (!(supported>0)) continue;
      const gap=upperHeight/upperArea-lowerHeight/lowerArea;
      if (gap<=0) continue;
      const radius=lever/lowerArea, metric=radius/hinge.referenceRadius;
      const length=Math.min(gap,settings.thickness/metric), start=gap-length, half=length/2;
      if (start>=target || !(start+half>start && gap>start+half)) continue;
      const change=this.pressureSlope*metric*supported*area*radius;
      events.push({pose:start,change},{pose:start+half,change:-2*change},{pose:gap,change});
      if (settings.abrasionCoefficient>0||capturePreview) this.links.push({patch,upperTip,lowerTip,upperArea,lowerArea,
        area:supported,start,half,metric});
    }
    this.moment = new WaferMoment(events);
  }

  preview(peakClosure:number, surfaceSlope?:(upper:boolean,cell:number)=>number, upperTips?:UpperTipFrame[]):FoodWaferPreview {
    if(!this.capturePreview) throw new Error("Wafer capture was not requested for this bite.");
    const limit=512;
    const audit = this.carried && upperTips?.length ? new UpperTipTraceAudit(upperTips, {
      ...this.state.hinge, initialOpening: this.state.initialOpening,
    }, peakClosure) : undefined;
    const patches:FoodWaferPreviewPatch[]=this.carried?.previewPatches(limit,peakClosure,audit)??[];
    const {grid,hinge,columns}=this.state, {taps,upper,lower,depth,radius,upperIndex,lowerIndex}=this.layout;
    const count=Math.min(limit,this.links.length);
    for(let j=0;j<count;j++){
      const l=this.links[Math.floor((j+.5)*this.links.length/count)];
      const bottom:WaferPoint=[0,0,0], roof:WaferPoint=[0,0,0];
      for(const i of l.patch.sites) {
        const t=taps[i],c=l.patch.center+t.offset,z=grid.originZ+(Math.floor(c/grid.nx)+.5)*grid.spacing;
        const wu=t.weight*axialWeight(upper[c]-l.upperTip,1/depth[c])/l.upperArea;
        const wl=t.weight*axialWeight(l.lowerTip-lower[c],1/depth[c])/l.lowerArea;
        if(wu){roof[0]+=wu*radius[c];roof[1]+=wu*upper[c];roof[2]+=wu*z;}
        if(wl){bottom[0]+=wl*radius[c];bottom[1]+=wl*lower[c];bottom[2]+=wl*z;}
      }
      const upperSlope=previewTangent(l,true),lowerSlope=previewTangent(l,false);
      const knots=[0,l.start,l.start+l.half,l.start+2*l.half].filter((v,i,all)=>!i||v>all[i-1]).map(c=>{
        const pen=Math.max(0,c-l.start)*l.metric;
        return {closure:c,bottom:[bottom[0],bottom[1]+c,bottom[2]] as WaferPoint,
          top:[roof[0],roof[1]+Math.min(0,c-l.start),roof[2]] as WaferPoint,
          compression:pen,pressure:Math.max(0,this.pressureSlope*Math.min(pen,2*l.half*l.metric-pen)),
          upperSlipMm:.5*upperSlope*pen,lowerSlipMm:.5*lowerSlope*pen};
      });
      patches.push({knots,tear:l.start+2*l.half,peakCompression:l.half*l.metric});
    }
    function previewTangent(l:Link,onUpper:boolean) {
      // Shared mode has no traced path. Estimate tangent travel from the
      // same exposed-face slope as its first recession substep.
      let sine=0;
      for(const i of l.patch.sites) {
        const t=taps[i],c=l.patch.center+t.offset, col=columns[c];
        const yy=onUpper?upper[c]-l.upperTip:l.lowerTip-lower[c];
        const w=t.weight*axialWeight(yy,1/depth[c])/(onUpper?l.upperArea:l.lowerArea);
        const cap=onUpper?col.upper[upperIndex[c]]:col.lower[lowerIndex[c]];
        if(!w||!cap) continue;
        if ((onUpper?col.upperStart:col.lowerEnd)!==(onUpper?upperIndex[c]:lowerIndex[c])) continue;
        const source=onUpper?cap.initialMinSlope:cap.initialMaxSlope;
        const slope=surfaceSlope?surfaceSlope(onUpper,c):source?Math.hypot(...source):0;
        const grad=radius[c]/hinge.referenceRadius*slope;
        sine+=w*grad/Math.hypot(1,grad);
      }
      return sine;
    }
    return {motion:this.settings.motion??"shared",peakClosure,spacing:grid.spacing,pressureSlope:this.pressureSlope,
      referenceRadius:hinge.referenceRadius,origin:hinge.origin,initialOpening:this.state.initialOpening,patches,
      ...(audit && {upperTips:audit.examples})};
  }

  /** Integrated pressure times relative food travel, including elastic
   * unloading if the bridge survived. Each surface takes half the relative
   * motion of the jaws; the caller scales by its wear susceptibility.
   * Dividing the surface-normal recession by cos(theta) maps it back to
   * the stored arc cap; sin(theta)/cos(theta) is the physical slope. */
  applyWear(peak: number, upperShare: number,
    chartSlope: (upper:boolean, cell:number) => number,
    remove: (upper:boolean, cell:number, capTravel:number) => void) {
    if (!this.settings.abrasionCoefficient||(!this.links.length&&!this.carried)) return;
    const {columns,grid} = this.state;
    const amounts = [new Map<number,number>(),new Map<number,number>()];
    if(this.carried) {
      // Each routed dose already represents a volume of enamel on a specific
      // original face. The cutter clips to the surviving cap, so even an
      // extreme dose cannot wear through a void into another surface.
      this.carried.deposit(peak,upperShare,amounts);
      for(let row=0;row<2;row++) for(const [cell,capTravel] of amounts[row])
        if(capTravel>0) remove(row===0,cell,capTravel);
      return;
    }
    for (const l of this.links) {
      if (peak<=l.start) continue;
      const h=l.half, penetration=Math.min(2*h,peak-l.start);
      // Integral of triangular loading pressure plus a straight elastic
      // unload with the original spring slope (permanent set after yield).
      const loadedLength = Math.min(penetration, h) * l.metric;
      const pressure = this.pressureSlope * loadedLength;
      const dose = this.settings.abrasionCoefficient * pressure * loadedLength * l.area;
      const upperScale = upperShare*dose / l.upperArea;
      const lowerScale = (1-upperShare)*dose / l.lowerArea;
      const {taps, upper, lower, upperIndex, lowerIndex} = this.layout;
      for (let i=0;i<l.patch.sites.length;i++) {
        const t=taps[l.patch.sites[i]], cell=l.patch.center+t.offset, c=columns[cell];
        const inverseDepth=1/this.layout.depth[cell];
        // Returning load through the same kernel conserves each patch's
        // dose. Its supported area never exceeds either face's coverage,
        // and the kernel weights summed across patches never exceed one.
        if (upperScale>0 && c.upperStart===upperIndex[cell]) {
          const share=upperScale*t.weight*axialWeight(upper[cell]-l.upperTip,inverseDepth);
          if (share>0) amounts[0].set(cell,(amounts[0].get(cell) ?? 0)+share);
        }
        if (lowerScale>0 && c.lowerEnd===lowerIndex[cell]) {
          const share=lowerScale*t.weight*axialWeight(l.lowerTip-lower[cell],inverseDepth);
          if (share>0) amounts[1].set(cell,(amounts[1].get(cell) ?? 0)+share);
        }
      }
    }
    // The upwind recession of a 2-D height field is monotone for lateral
    // advance / spacing <= 1/sqrt(2). Subdivide large doses, using the
    // updated surface each time. Keep the measured food loading fixed.
    const sites: { upper:boolean; cell:number; layer:number; amount:number; travel:number }[] = [];
    let maxLateralAdvance = 0;
    for (let row=0;row<2;row++) for (const [cell,amount] of amounts[row]) {
      const c = columns[cell], upper = row === 0;
      maxLateralAdvance = Math.max(maxLateralAdvance,amount);
      sites.push({upper,cell,layer:upper ? c.upperStart : c.lowerEnd,amount,travel:0});
    }
    if (!sites.length) return;
    const steps = Math.max(1,Math.ceil(maxLateralAdvance/(grid.spacing * Math.SQRT1_2)));
    for (let step=0;step<steps;step++) {
      for (const site of sites) {
        const c = columns[site.cell];
        // After a cap wears through, its dose cannot cross a void and start
        // cutting a newly exposed slab that the plant never touched.
        site.travel = (site.upper ? c.upperStart : c.lowerEnd) === site.layer
          ? site.amount/steps * chartSlope(site.upper,site.cell) : 0;
      }
      const beforeUpper = this.state.removedUpperVolume, beforeLower = this.state.removedLowerVolume;
      for (const site of sites) if (site.travel > 0) remove(site.upper,site.cell,site.travel);
      if (this.state.removedUpperVolume === beforeUpper && this.state.removedLowerVolume === beforeLower) break;
    }
  }
}

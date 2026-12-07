import { sampleSolidColumns, validateGeometry, type WearGeometry, type WearGrid } from "./engine";
import type { Vec3 } from "./crownRows";

/** A physical planar chart, in millimetres. Normal points from lower to upper.
 * The chart is used only for a small elastic-contact diagnostic; it is not a
 * soft support at each wear-grid column and it does not alter either mesh. */
export interface ElasticContactFrame {
  originMm: Vec3;
  tangentU: Vec3;
  normal: Vec3;
  tangentV: Vec3;
}

const dot = (a: Vec3, b: Vec3) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
function unit(a: Vec3): Vec3 {
  const length = Math.hypot(...a);
  if (!Number.isFinite(length) || length < 1e-12) throw Error("A contact-plane axis must have nonzero finite length.");
  return a.map(v => v/length) as Vec3;
}

export function makeElasticContactFrame(originMm: Vec3, normalLowerToUpper: Vec3, tangentHint: Vec3 = [1, 0, 0]): ElasticContactFrame {
  if (!originMm.every(Number.isFinite)) throw Error("Contact-plane origin must be finite.");
  const normal = unit(normalLowerToUpper);
  let hint = tangentHint;
  if (!hint.every(Number.isFinite)) throw Error("Contact-plane tangent hint must be finite.");
  if (Math.abs(dot(unit(hint), normal)) > .999) hint = Math.abs(normal[2]) < .9 ? [0, 0, 1] : [0, 1, 0];
  const parallel = dot(hint, normal);
  const tangentU = unit(hint.map((v,k) => v-parallel*normal[k]) as Vec3);
  return { originMm: [...originMm], tangentU, normal, tangentV: cross(tangentU, normal) };
}

export function elasticContactWorldPoint(frame: ElasticContactFrame, uMm: number, heightMm: number, vMm: number): Vec3 {
  return frame.originMm.map((v,k) => v + uMm*frame.tangentU[k] + heightMm*frame.normal[k] + vMm*frame.tangentV[k]) as Vec3;
}

export interface ElasticContactPatchOptions {
  frame: ElasticContactFrame;
  spacingMm: number;
  nx: number;
  nz: number;
  /** Keep only the 4-connected opposing-surface component containing the
   * smallest signed gap. This avoids coupling unrelated isolated islands. */
  connectedOnly?: boolean;
  /** Exclude surfaces farther than this from the plane along its normal.
   * Optional geometric locality bound, not a gap-clipping or smoothing rule. */
  maxSurfaceDistanceMm?: number;
}

export interface ElasticContactPatch {
  frame: ElasticContactFrame;
  grid: WearGrid;
  xMm: Float64Array;
  zMm: Float64Array;
  /** Absolute signed upper-minus-lower gap at the supplied rigid pose. Negative
   * values are retained, so seating errors cannot be hidden by this adapter. */
  gapsMm: Float64Array;
  upperHeightMm: Float64Array;
  lowerHeightMm: Float64Array;
  /** Per-cell [dheight/du, dheight/dv] from the actual intersected triangle. */
  upperSlopes: Float64Array;
  lowerSlopes: Float64Array;
  valid: Uint8Array;
  projectedCellAreaMm2: number;
  stats: {
    validCells: number;
    removedDisconnectedCells: number;
    openUpperRays: number;
    openLowerRays: number;
    minimumGapMm: number;
    minimumGapCell: number;
    overlappingCells: number;
    maxUpperSlope: number;
    maxLowerSlope: number;
    maxOpposingNormalMismatchDeg: number;
    boundaryValidCells: number;
  };
}

function project(geometry: WearGeometry, frame: ElasticContactFrame): WearGeometry {
  validateGeometry(geometry, "Elastic contact source");
  const positions = new Float32Array(geometry.positions.length);
  for (let i=0;i<positions.length;i+=3) {
    const p = geometry.positions;
    const q: Vec3 = [p[i]-frame.originMm[0], p[i+1]-frame.originMm[1], p[i+2]-frame.originMm[2]];
    positions[i] = dot(q, frame.tangentU);
    positions[i+1] = dot(q, frame.normal);
    positions[i+2] = dot(q, frame.tangentV);
  }
  return { positions, indices: geometry.indices };
}

/** Independently rasterize original source triangles at the requested physical
 * spacing. This deliberately does not interpolate a prior wear grid. The two
 * facing caps are the lower boundary of the upper solid and upper boundary of
 * the lower solid. Open rays are excluded by the shared winding rasterizer.
 * A local half-space interpretation still requires a small patch and modest
 * slopes; the returned diagnostics expose those restrictions to the caller. */
export function sampleElasticContactPatch(upper: WearGeometry, lower: WearGeometry, options: ElasticContactPatchOptions): ElasticContactPatch {
  const { spacingMm: h, nx, nz } = options;
  if (!Number.isFinite(h) || h<=0 || !Number.isSafeInteger(nx) || !Number.isSafeInteger(nz) || nx<1 || nz<1 || nx*nz>262144)
    throw Error("Contact patch needs positive spacing and bounded positive integer dimensions.");
  if (options.maxSurfaceDistanceMm !== undefined && (!Number.isFinite(options.maxSurfaceDistanceMm) || options.maxSurfaceDistanceMm<=0))
    throw Error("The local surface-distance bound must be positive and finite.");
  // Normalize and validate even if a caller constructed the frame directly.
  const frame = makeElasticContactFrame(options.frame.originMm, options.frame.normal, options.frame.tangentU);
  // Compensate the rasterizer's deterministic subcell offset: exact symmetric
  // physical sample positions are retained across all independent resolutions.
  const grid: WearGrid = { originX: -(nx-1)*h/2-.500013*h, originZ: -(nz-1)*h/2-.500029*h, spacing: h, nx, nz };
  const upperRaster = sampleSolidColumns(project(upper, frame), grid, h*1e-8, () => {}, true);
  const lowerRaster = sampleSolidColumns(project(lower, frame), grid, h*1e-8, () => {}, true);
  const count = nx*nz;
  const xMm = new Float64Array(count), zMm = new Float64Array(count), gapsMm = new Float64Array(count).fill(Infinity);
  const upperHeightMm = new Float64Array(count).fill(NaN), lowerHeightMm = new Float64Array(count).fill(NaN);
  const upperSlopes = new Float64Array(count*2).fill(NaN), lowerSlopes = new Float64Array(count*2).fill(NaN);
  const valid = new Uint8Array(count);
  let minimumGapMm=Infinity, minimumGapCell=-1;
  for (let cell=0;cell<count;cell++) {
    xMm[cell] = (cell%nx-(nx-1)/2)*h;
    zMm[cell] = (Math.floor(cell/nx)-(nz-1)/2)*h;
    const u=upperRaster.columns[cell][0], ls=lowerRaster.columns[cell], l=ls[ls.length-1];
    if (!u || !l || !u.initialMinSlope || !l.initialMaxSlope) continue;
    if (options.maxSurfaceDistanceMm !== undefined && Math.max(Math.abs(u.min),Math.abs(l.max))>options.maxSurfaceDistanceMm) continue;
    const gap=u.min-l.max;
    valid[cell]=1; gapsMm[cell]=gap; upperHeightMm[cell]=u.min; lowerHeightMm[cell]=l.max;
    upperSlopes.set(u.initialMinSlope,cell*2); lowerSlopes.set(l.initialMaxSlope,cell*2);
    if (gap<minimumGapMm) { minimumGapMm=gap; minimumGapCell=cell; }
  }
  let removedDisconnectedCells=0;
  if (options.connectedOnly !== false && minimumGapCell>=0) {
    const keep=new Uint8Array(count), queue=[minimumGapCell]; keep[minimumGapCell]=1;
    for (let q=0;q<queue.length;q++) {
      const c=queue[q], x=c%nx, z=Math.floor(c/nx);
      for (const n of [x>0?c-1:-1,x+1<nx?c+1:-1,z>0?c-nx:-1,z+1<nz?c+nx:-1])
        if (n>=0 && valid[n] && !keep[n]) { keep[n]=1; queue.push(n); }
    }
    for (let c=0;c<count;c++) if (valid[c] && !keep[c]) { valid[c]=0; gapsMm[c]=Infinity; removedDisconnectedCells++; }
  }
  let validCells=0, overlappingCells=0, maxUpperSlope=0, maxLowerSlope=0, maxOpposingNormalMismatchDeg=0, boundaryValidCells=0;
  for (let c=0;c<count;c++) if (valid[c]) {
    validCells++; if (gapsMm[c]<-h*1e-7) overlappingCells++;
    const ux=upperSlopes[c*2], uz=upperSlopes[c*2+1], lx=lowerSlopes[c*2], lz=lowerSlopes[c*2+1];
    maxUpperSlope=Math.max(maxUpperSlope,Math.hypot(ux,uz)); maxLowerSlope=Math.max(maxLowerSlope,Math.hypot(lx,lz));
    const cosine=(1+ux*lx+uz*lz)/(Math.hypot(1,ux,uz)*Math.hypot(1,lx,lz));
    maxOpposingNormalMismatchDeg=Math.max(maxOpposingNormalMismatchDeg,Math.acos(Math.max(-1,Math.min(1,cosine)))*180/Math.PI);
    if (c%nx===0 || c%nx===nx-1 || c<nx || c>=count-nx) boundaryValidCells++;
  }
  return { frame, grid, xMm, zMm, gapsMm, upperHeightMm, lowerHeightMm, upperSlopes, lowerSlopes, valid,
    projectedCellAreaMm2:h*h, stats:{validCells,removedDisconnectedCells,openUpperRays:upperRaster.openColumns,openLowerRays:lowerRaster.openColumns,
      minimumGapMm,minimumGapCell,overlappingCells,maxUpperSlope,maxLowerSlope,maxOpposingNormalMismatchDeg,boundaryValidCells} };
}

export function elasticContactCellPoint(patch: ElasticContactPatch, cell: number, side: "upper" | "lower" | "midpoint" = "midpoint"): Vec3 {
  if (!Number.isSafeInteger(cell) || cell<0 || cell>=patch.valid.length || !patch.valid[cell]) throw Error("Requested contact cell is unavailable.");
  const height = side==="upper" ? patch.upperHeightMm[cell] : side==="lower" ? patch.lowerHeightMm[cell] : (patch.upperHeightMm[cell]+patch.lowerHeightMm[cell])/2;
  return elasticContactWorldPoint(patch.frame,patch.xMm[cell],height,patch.zMm[cell]);
}

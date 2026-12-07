import {prepareWearColumns,validateGeometry,type PrepareWearOptions,type WearGeometry,type WearGrid} from "./engine";
import {prepareHingeWear,type HingeClosureSettings,type HingeWearState} from "./hingeClosure";
import {sampleHingeColumns} from "./hingeSampling";
import {jawHingeOrigin} from "./hingeReference";
import {validateContactSpread} from "./gaussianContact";
import {validateSlidingWear} from "./slidingWear";
import type {Vec3} from "./crownRows";

export type FoodContactResolution="standard"|"refined";
export interface FoodContactResolutionInfo {
  resolution:FoodContactResolution;
  subdivision:1|2;
  baseSpacing:number;
  effectiveSpacing:number;
  areaSamplesPerCell:1|4;
}

/** Saved older runs retain their original grid unless refinement is selected. */
export function normalizeFoodContactResolution(value?:unknown):FoodContactResolution {
  if(value===undefined)return "standard";
  if(value!=="standard"&&value!=="refined")throw Error("Choose Standard or Refined contact resolution.");
  return value;
}

export function foodContactResolutionInfo(baseSpacing:number,resolution?:FoodContactResolution):FoodContactResolutionInfo {
  if(!Number.isFinite(baseSpacing)||baseSpacing<=0)throw Error("Choose a positive finite grid spacing.");
  const mode=normalizeFoodContactResolution(resolution),subdivision=mode==="refined"?2:1;
  const effectiveSpacing=baseSpacing/subdivision;
  if(!(effectiveSpacing>0&&Number.isFinite(effectiveSpacing)))throw Error("The refined grid spacing cannot be represented.");
  return {resolution:mode,subdivision,baseSpacing,effectiveSpacing,areaSamplesPerCell:subdivision===2?4:1};
}

/** Plan the ordinary complete-row hinge footprint without sampling triangles.
 * Keeping the same parent bounds makes refined cells an exact 2x2 partition.
 * The storage/mesher/food topology all use a uniform grid: this is intentionally
 * full-footprint refinement, not a mixed-resolution or cropped material model.
 */
function parentHingeGrid(upper:WearGeometry,lower:WearGeometry,spacing:number,origin:Vec3):WearGrid {
  const bounds=[validateGeometry(upper,"Upper row"),validateGeometry(lower,"Lower row")];
  let minRadius=Infinity,maxRadius=0,minZ=Infinity,maxZ=-Infinity;
  for(const box of bounds){
    const dx=box.minX-origin[0];
    if(!(dx>0))throw Error("Move the hinge farther back so both toothrows and their bases are anterior to its axis.");
    const dy=Math.max(0,origin[1]-box.maxY,box.minY-origin[1]);
    minRadius=Math.min(minRadius,Math.hypot(dx,dy));
    maxRadius=Math.max(maxRadius,Math.hypot(box.maxX-origin[0],Math.max(Math.abs(box.minY-origin[1]),Math.abs(box.maxY-origin[1]))));
    minZ=Math.min(minZ,box.minZ);maxZ=Math.max(maxZ,box.maxZ);
  }
  const originX=Math.floor(minRadius/spacing)*spacing,originZ=Math.floor(minZ/spacing)*spacing;
  const nx=Math.max(1,Math.ceil((maxRadius-originX)/spacing)),nz=Math.max(1,Math.ceil((maxZ-originZ)/spacing));
  return {originX,originZ,spacing,nx,nz};
}

/** Prepare persistent 2x2 material subcells from the ORIGINAL configured mesh.
 * No original cell's height, normal, occupancy or wear is interpolated/copied.
 * Each child retains all its solid intervals and receives only its own contact
 * dose. The existing solver therefore also evaluates food coverage and support
 * locations on the finer lattice. Area integration is improved by resolution;
 * coverage within each child is still point sampled, not an exact area clip.
 *
 * Refinement is a setup operation. Calling this function after wear with the
 * original source would reset material, so the worker must require rebuilding
 * when the numerical setting changes. Existing column budgets are unchanged.
 */
export function prepareFoodHingeWear(
  upper:WearGeometry,lower:WearGeometry,options:PrepareWearOptions,
  settings:HingeClosureSettings,rearPoint:Vec3,resolution?:FoodContactResolution
):HingeWearState {
  const numerical=foodContactResolutionInfo(options.spacing,resolution);
  if(numerical.resolution==="standard")return prepareHingeWear(upper,lower,options,settings,rearPoint);
  const {distance,offset}=settings,{maxColumns=300_000,onProgress}=options;
  if(!Number.isFinite(distance)||distance<=0||!Number.isFinite(offset)||!rearPoint.every(Number.isFinite))
    throw Error("Use a positive hinge distance and a finite vertical offset.");
  if(!Number.isSafeInteger(maxColumns)||maxColumns<=0)throw Error("Choose a positive finite grid spacing and column budget.");
  if(options.startingGap!=null&&(!Number.isFinite(options.startingGap)||options.startingGap<0))
    throw Error("Starting gap must be finite and nonnegative.");
  const spacing=numerical.effectiveSpacing;
  validateContactSpread(spacing,options.contactSpread??0);validateSlidingWear(options);
  if((options.chipThickness??0)!==0)throw Error("Hinged closure requires thin-wall chipping to be zero.");
  const origin=jawHingeOrigin(rearPoint,settings),referenceRadius=Math.hypot(distance,offset);
  const parent=parentHingeGrid(upper,lower,options.spacing,origin);
  const grid:WearGrid={originX:parent.originX,originZ:parent.originZ,nx:parent.nx*2,nz:parent.nz*2,spacing};
  const count=grid.nx*grid.nz;
  if(!Number.isSafeInteger(count)||count>maxColumns)
    throw Error(`Refined contact at ${spacing.toPrecision(4)} mm needs ${Math.ceil(count).toLocaleString()} columns (limit ${maxColumns.toLocaleString()}). Increase the base grid spacing or choose Standard contact.`);
  const upperRaster=sampleHingeColumns(upper,grid,spacing*1e-8,origin,referenceRadius,
    fraction=>onProgress?.(fraction*.45,"Sampling upper 2 × 2 contact subcells"),options.slidingWear);
  const lowerRaster=sampleHingeColumns(lower,grid,spacing*1e-8,origin,referenceRadius,
    fraction=>onProgress?.(.45+fraction*.45,"Sampling lower 2 × 2 contact subcells"),options.slidingWear);
  const state=prepareWearColumns(grid,upperRaster,lowerRaster,{...options,spacing},referenceRadius);
  if(state.firstContactClosure/referenceRadius>=Math.PI||Math.abs(state.initialOpening/referenceRadius)>=Math.PI)
    throw Error("Reduce the starting gap or adjust the setup to keep the jaw within a half turn of the configured pose.");
  return {...state,hinge:{distance,offset,origin,rearPoint:[...rearPoint],referenceRadius}};
}

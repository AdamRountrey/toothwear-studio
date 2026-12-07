export interface ReducedBundleVariation {enabled:boolean;seed:number}
export interface BundleBlade {dx:number;dz:number;length:number;width:number;angle:number;cos:number;sin:number}
export const BUNDLE_PLACEMENT_MODEL="seeded-three-leaf-overlap-v1";
export const BUNDLE_JITTER={alongRowMm:8,acrossRowMm:3,angleDegrees:6} as const;
const templates=[
  {dx:-20,dz:-1,length:136,width:20,angle:3},
  {dx:0,dz:0,length:142,width:22,angle:-3},
  {dx:20,dz:0,length:126,width:18,angle:2},
];

/** Omitted settings preserve earlier fixed-placement runs and reports. */
export function normalizeBundleVariation(input?:ReducedBundleVariation):ReducedBundleVariation {
  if(input===undefined)return {enabled:false,seed:1};
  if(!input||typeof input!=="object"||typeof input.enabled!=="boolean"||!Number.isInteger(input.seed)||input.seed<0||input.seed>0xffffffff)
    throw Error("Use a whole-number bundle seed from 0 to 4294967295.");
  return {enabled:input.enabled,seed:input.seed};
}

/** A counter-addressed PRNG: previewing and retrying a bite cannot consume or
 * change its arrangement. Each independent fresh bundle preserves leaf size
 * and thickness; only in-plane positions and headings change. */
export function createBundleBlades(input:ReducedBundleVariation|undefined,biteIndex:number):BundleBlade[] {
  const variation=normalizeBundleVariation(input);
  if(!Number.isSafeInteger(biteIndex)||biteIndex<0)throw Error("Invalid bundle bite index.");
  let word=(variation.seed^Math.imul((biteIndex+1)>>>0,0x9e3779b9))>>>0;
  function uniform(){
    word=(word+0x6d2b79f5)>>>0;
    let t=Math.imul(word^(word>>>15),word|1);
    t^=t+Math.imul(t^(t>>>7),t|61);
    return ((t^(t>>>14))>>>0)/4294967296*2-1;
  }
  return templates.map(base=>{
    const dx=base.dx+(variation.enabled?uniform()*BUNDLE_JITTER.alongRowMm:0);
    const dz=base.dz+(variation.enabled?uniform()*BUNDLE_JITTER.acrossRowMm:0);
    const angle=base.angle+(variation.enabled?uniform()*BUNDLE_JITTER.angleDegrees:0);
    return {...base,dx,dz,angle,cos:Math.cos(angle*Math.PI/180),sin:Math.sin(angle*Math.PI/180)};
  });
}

/** Conservative envelope for all permitted placements, relative to feedCentre.
 * Tooth geometry and slopes can be cached for this envelope across bites. */
export function bundleBounds(input?:ReducedBundleVariation):[number,number,number,number] {
  const varying=normalizeBundleVariation(input).enabled;
  const limits:[number,number,number,number]=[Infinity,-Infinity,Infinity,-Infinity];
  for(const b of templates){
    const angle=(Math.abs(b.angle)+(varying?BUNDLE_JITTER.angleDegrees:0))*Math.PI/180;
    const halfX=b.length/2+b.width/2*Math.sin(angle)+(varying?BUNDLE_JITTER.alongRowMm:0);
    const halfZ=b.width/2+b.length/2*Math.sin(angle)+(varying?BUNDLE_JITTER.acrossRowMm:0);
    limits[0]=Math.min(limits[0],b.dx-halfX);limits[1]=Math.max(limits[1],b.dx+halfX);
    limits[2]=Math.min(limits[2],b.dz-halfZ);limits[3]=Math.max(limits[3],b.dz+halfZ);
  }
  return limits;
}

export function bundleMask(blades:readonly BundleBlade[],x:number,z:number):number {
  let mask=0;
  for(let i=0;i<blades.length;i++){
    const b=blades[i],dx=x-b.dx,dz=z-b.dz;
    if((2*(dx*b.cos+dz*b.sin)/b.length)**2+(2*(-dx*b.sin+dz*b.cos)/b.width)**2<1)mask|=1<<i;
  }
  return mask;
}

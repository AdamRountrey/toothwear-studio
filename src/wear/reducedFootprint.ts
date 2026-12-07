import type {HingeWearState} from "./hingeClosure";
interface Segment {
  xmin: number;
  xmax: number;
  zmin: number;
  zmax: number;
}

interface Tree extends Segment {
  segments?: Segment[];
  left?: Tree;
  right?: Tree;
}

function segmentTree(segments: Segment[]): Tree {
  const node: Tree = {xmin:Infinity,xmax:-Infinity,zmin:Infinity,zmax:-Infinity};
  for (const s of segments) {
    node.xmin = Math.min(node.xmin,s.xmin);
    node.zmin = Math.min(node.zmin,s.zmin);
    node.xmax = Math.max(node.xmax,s.xmax);
    node.zmax = Math.max(node.zmax,s.zmax);
  }
  if (segments.length <= 12) {
    node.segments = segments;
    return node;
  }
  const alongX = node.xmax-node.xmin > node.zmax-node.zmin;
  segments.sort((a,b) => alongX ? a.xmin+a.xmax-b.xmin-b.xmax : a.zmin+a.zmax-b.zmin-b.zmax);
  const mid = Math.floor(segments.length/2);
  node.left = segmentTree(segments.slice(0,mid));
  node.right = segmentTree(segments.slice(mid));
  return node;
}

function distanceSquared(x: number, z: number, box: Segment) {
  const dx = Math.max(0, box.xmin-x, x-box.xmax), dz = Math.max(0, box.zmin-z, z-box.zmax);
  return dx*dx+dz*dz;
}

function nearestEdge(x: number, z: number, tree: Tree, best = Infinity): number {
  if (distanceSquared(x, z, tree) >= best) return best;
  if (tree.segments) {
    for (const segment of tree.segments) best = Math.min(best, distanceSquared(x,z,segment));
    return best;
  }
  const left = tree.left!, right = tree.right!;
  if (distanceSquared(x,z,left) < distanceSquared(x,z,right)) {
    return nearestEdge(x,z,right,nearestEdge(x,z,left,best));
  }
  return nearestEdge(x,z,left,nearestEdge(x,z,right,best));
}

/** Exterior edges of the discrete food footprint in physical x,z. Ringed
 * disk samples or distances to another sample's centre can move the edge
 * when contact resolution changes. These edges depend only on the tooth grid. */
export function edgeDistance(state:HingeWearState, cells:Map<number,{cell:number}>, planeY:number) {
  const {spacing,nx,nz,originX,originZ} = state.grid;
  const [hx,hy] = state.hinge.origin, dy = planeY-hy;
  const edgeX = (ir: number) => {
    const r = originX + ir*spacing;
    return hx + Math.sqrt(Math.max(0,r*r-dy*dy));
  };
  const edges: Segment[] = [];
  for (const node of cells.values()) {
    const ir = node.cell%nx, iz = Math.floor(node.cell/nx);
    const zmin = originZ+iz*spacing, zmax = zmin+spacing;
    const xmin = edgeX(ir), xmax = edgeX(ir+1);
    if (ir === 0 || !cells.has(node.cell-1)) edges.push({xmin,xmax:xmin,zmin,zmax});
    if (ir === nx-1 || !cells.has(node.cell+1)) edges.push({xmin:xmax,xmax,zmin,zmax});
    if (iz === 0 || !cells.has(node.cell-nx)) edges.push({xmin,xmax,zmin,zmax:zmin});
    if (iz === nz-1 || !cells.has(node.cell+nx)) edges.push({xmin,xmax,zmin:zmax,zmax});
  }
  if (!edges.length) throw Error("The carrier food footprint has no boundary.");
  const tree=segmentTree(edges);
  return (x:number,z:number)=>Math.sqrt(nearestEdge(x,z,tree));
}

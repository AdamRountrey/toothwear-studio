import type { ReducedGeometry } from "./reducedFoodKernel.mjs";

export const NEIGHBOR_MAX_SPAN_MM: 45;
export interface NeighborPinchBridge {
  /** Left endpoint; the force kernel determines the actual reaction direction. */
  upperSiteIndex: number;
  /** Right endpoint, emitted once rather than again as a reversed duplicate. */
  lowerSiteIndex: number;
  /** Inclusive path through every crossed cell on this uninterrupted leaf lane. */
  pathSiteIndices: number[];
  /** Entire contact patch supplying the left endpoint's local pinch grip. */
  firstGripSiteIndices: number[];
  /** Entire contact patch supplying the right endpoint's local pinch grip. */
  secondGripSiteIndices: number[];
  /** Fraction of that patch's grip budget, after span/footprint rejections. */
  firstGripShare: number;
  secondGripShare: number;
  leafBit: number;
  widthMm: number;
  spanMm: number;
}
export function buildNeighborPinchBridges(geometry: ReducedGeometry): NeighborPinchBridge[];

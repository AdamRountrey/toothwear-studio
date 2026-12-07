export interface ElasticContactInput {
  xMm:ArrayLike<number>;zMm:ArrayLike<number>;gapsMm:ArrayLike<number>;
  spacingMm:number;reducedModulusMPa:number;
}
export interface ElasticContactResult {
  forcesN:Float64Array;pressuresMPa:Float64Array;displacementsMm:Float64Array;clearanceMm:Float64Array;
  approachMm:number;elasticApproachMm:number;forceResidualN:number;complementarityMm:number;
  iterations:number;converged:boolean;contactCount:number;contactAreaMm2:number;maxPressureMPa:number;
  strainEnergyNmm:number;minClearanceMm:number;loadSumN:number;validCells:number;validIndices:Int32Array;
  spacingMm:number;reducedModulusMPa:number;toleranceMm:number;prepareMs:number;solveMs:number;
  workspaceBytes:number;model:string;
  boundaryLoadedCells:number;boundaryLoadN:number;boundaryLoadFraction:number;
}
export function prepareElasticContact(input:ElasticContactInput,module:WebAssembly.Module):{
  solve:(forceN:number,options?:{toleranceMm?:number;maxIterations?:number})=>ElasticContactResult;
  validCells:number;prepareMs:number;workspaceBytes:number;
};
export function solveElasticContact(input:ElasticContactInput&{forceN:number;toleranceMm?:number;maxIterations?:number},module:WebAssembly.Module):ElasticContactResult;
export function reducedElasticModulus(E1:number,nu1:number,E2:number,nu2:number):number;

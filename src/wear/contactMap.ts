import type { BiteContactMap, BiteContactMapRow, BiteContactTracker, SurfaceExposure } from "./contactDiagnostics";
import type { WearState } from "./engine";
import { hingeSurfaceBasis, type HingeWearState } from "./hingeClosure";

function capCornerWriter(state: WearState, row: "upper" | "lower") {
  const { originX, originZ, spacing, nx } = state.grid;
  const hinged = "hinge" in state ? state as HingeWearState : undefined;
  const basis = hinged && hingeSurfaceBasis(hinged, row);
  const lift = (row === "upper" ? -1 : 1) * .016 * spacing;
  return (corners: Float32Array, index: number, cell: number, y: number) => {
    const x = originX + (cell % nx) * spacing, z = originZ + Math.floor(cell / nx) * spacing;
    const d = basis?.edgeDirection(y - basis.seating);
    for (let k=0; k<4; k++) {
      const offset = index * 12 + k * 3;
      const r = k===1 || k===2 ? x+spacing : x;
      corners[offset] = hinged && d ? hinged.hinge.origin[0]+r*d.x-lift*d.ny : r;
      corners[offset+1] = hinged && d ? hinged.hinge.origin[1]+r*d.y+lift*d.nx : y+lift;
      corners[offset+2] = k>=2 ? z+spacing : z;
    }
  };
}

type RowLedger = { upper: Float64Array; lower: Float64Array };

export function buildRemovalMap(state: HingeWearState, ledger: { food: RowLedger; direct: RowLedger }, bite: number): BiteContactMap {
  function rowMap(row: "upper" | "lower"): BiteContactMapRow {
    const cells: number[] = [];
    const food = ledger.food[row], direct = ledger.direct[row], upper = row === "upper";
    for (let cell=0; cell<food.length; cell++) {
      if (!(food[cell]>0 || direct[cell]>0)) continue;
      const col = state.columns[cell], cap = col[row][upper ? col.upperStart : col.lowerEnd];
      if (cap && cap.max>cap.min) cells.push(cell);
    }
    const count=cells.length, corners=new Float32Array(12*count);
    const writeCorners=capCornerWriter(state,row);
    for (const [i, cell] of cells.entries()) {
      const col=state.columns[cell], cap=col[row][upper ? col.upperStart : col.lowerEnd];
      writeCorners(corners,i,cell,upper ? cap.min : cap.max);
    }
    return { corners, foodWear: Float32Array.from(cells,cell=>food[cell]),
      directWear: Float32Array.from(cells,cell=>direct[cell]), pressure:new Float32Array(count),
      slip:new Float32Array(count), pressureWear:new Float32Array(count),
      repeats:new Uint32Array(count), unresolved:new Uint8Array(count) };
  }
  return {bite, pressureCutoff:0, upper:rowMap("upper"), lower:rowMap("lower")};
}

/** Build display buffers only when the worker sends a frame. Copy the scalar
 * data so transferring the frame never detaches the live solver's history. */
export function buildContactMap(state: WearState, tracker: BiteContactTracker, bite: number): BiteContactMap {
  function rowMap(row: "upper" | "lower"): BiteContactMapRow {
    const upper = row === "upper", sites: SurfaceExposure[] = [];
    for (const site of tracker.surfaceExposures(row)) {
      const column = state.columns[site.cell];
      if (site.layer !== (upper ? column.upperStart : column.lowerEnd)) continue;
      const cap = column[row][site.layer];
      if (cap && cap.max - cap.min > state.epsilon && (site.lastLoadedBite === tracker.bite || site.repeats > 0)) sites.push(site);
    }
    const count = sites.length, corners = new Float32Array(12 * count), pressure = new Float32Array(count);
    const slip = new Float32Array(count), pressureWear = new Float32Array(count);
    const repeats = new Uint32Array(count), unresolved = new Uint8Array(count);
    const writeCorners = capCornerWriter(state,row);
    for (let i = 0; i < count; i++) {
      const site = sites[i], cap = state.columns[site.cell][row][site.layer];
      const y = upper ? cap.min : cap.max;
      writeCorners(corners,i,site.cell,y);
      if (site.lastLoadedBite === tracker.bite) {
        pressure[i] = site.pressure;
        slip[i] = site.slip;
        pressureWear[i] = site.pressureWear;
        unresolved[i] = Number(site.unresolved);
      }
      repeats[i] = site.repeats;
    }
    return { corners, pressure, slip, pressureWear, repeats, unresolved };
  }
  return { bite, pressureCutoff: tracker.pressureCutoff, upper: rowMap("upper"), lower: rowMap("lower") };
}

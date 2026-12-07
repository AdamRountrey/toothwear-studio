import { expect, it } from "vitest";
import { buildNeighborPinchBridges, NEIGHBOR_MAX_SPAN_MM } from "../src/wear/reducedFoodConnectivity.mjs";
import type { ReducedGeometry } from "../src/wear/reducedFoodKernel.mjs";

function fixture(q: number[][], spacing = 1): ReducedGeometry {
  const nx = q[0].length;
  return {
    grid: { nx, nz: q.length }, spacing, initialClosureMm: -4, checkThroughMm: 2,
    referenceRadius: 200, patchColumns: [], feed: { leaves: [{ thickness: .24 }] },
    setup: { stiffnessNPerMm3: 47.2, torqueNm: 160 },
    material: { compressionModulusMPa: 4, crushYieldMPa: .35, crushHardeningMPa: .6,
      maxPlasticStrain: .72, minimumThicknessFraction: .12, membraneModulusMPa: 28,
      tearStrengthMPa: 2, tearEnergyNPerMm: .35 },
    sites: q.flatMap((row, iz) => row.map((first, ix) => ({
      node: { cell: iz * nx + ix, x: ix * spacing, z: iz * spacing, r: 200 + ix * spacing,
        metric: 1, referenceArc: 0, cosPlane: 1, lo: 0, hi: first + .24,
        total: .24, mask: 1, upperCos: 1, lowerCos: 1 },
      projectedAreaMm2: spacing ** 2, exitDistanceMm: 10,
    }))),
  };
}

function cells(g: ReducedGeometry) {
  return buildNeighborPinchBridges(g).map(b => ({
    endpoints: [g.sites[b.upperSiteIndex].node.cell, g.sites[b.lowerSiteIndex].node.cell],
    path: b.pathSiteIndices.map(i => g.sites[i].node.cell), leaf: b.leafBit,
  }));
}

it("connects adjacent patches once, through every crossed cell, independent of site order", () => {
  const g = fixture([[0, 9, 1, 9, 0]]);
  const expected = [
    { endpoints: [0, 2], path: [0, 1, 2], leaf: 1 },
    { endpoints: [2, 4], path: [2, 3, 4], leaf: 1 },
  ];
  expect(cells(g)).toEqual(expected);
  g.sites = [g.sites[3], g.sites[0], g.sites[4], g.sites[1], g.sites[2]];
  expect(cells(g)).toEqual(expected);
});

it("selects the earliest-closing sample within each contiguous pinch patch", () => {
  const g = fixture([[1, -.5, 0, 9, 2, -1, 1]]);
  expect(cells(g)).toEqual([{ endpoints: [1, 5], path: [1, 2, 3, 4, 5], leaf: 1 }]);
  expect(buildNeighborPinchBridges(fixture([[0, 0, 0]]))).toHaveLength(0);
});

it("keeps overlapping leaves distinct and never bridges a missing leaf footprint or grid cell", () => {
  const g = fixture([[0, 9, 0, 9, 0]]);
  g.sites.forEach(site => { site.node.mask = 3; });
  g.sites[3].node.mask = 1;
  expect(cells(g)).toEqual([
    { endpoints: [0, 2], path: [0, 1, 2], leaf: 1 },
    { endpoints: [2, 4], path: [2, 3, 4], leaf: 1 },
    { endpoints: [0, 2], path: [0, 1, 2], leaf: 2 },
  ]);
  g.sites = g.sites.filter(site => site.node.cell !== 1);
  expect(cells(g)).toEqual([{ endpoints: [2, 4], path: [2, 3, 4], leaf: 1 }]);
});

it("bounds physical span and cannot skip an intervening support to find another connection", () => {
  expect(NEIGHBOR_MAX_SPAN_MM).toBe(45);
  const g = fixture([[0, 9, 0, 9, 0]], 23);
  expect(buildNeighborPinchBridges(g)).toHaveLength(0);
  g.sites[4].node.x = 47;
  expect(cells(g)).toEqual([{ endpoints: [2, 4], path: [2, 3, 4], leaf: 1 }]);
});

it("preserves total material width when Z sampling is refined without mixing neighboring lanes", () => {
  const coarse = fixture([[0, 9, 0], [0, 9, 0]], 1);
  const fine = fixture(Array.from({ length: 4 }, () => [0, 9, 9, 9, 0]), .5);
  for (const g of [coarse, fine]) {
    const bridges = buildNeighborPinchBridges(g);
    expect(bridges.reduce((sum, b) => sum + b.widthMm, 0)).toBe(2);
    for (const b of bridges) {
      expect(b.widthMm).toBe(g.spacing);
      expect(b.spanMm).toBe(2);
      expect(new Set(b.pathSiteIndices.map(i => Math.floor(g.sites[i].node.cell / g.grid.nx))).size).toBe(1);
    }
  }
});

it("integrates the complete pinch patch and shares its grip across incident bridges", () => {
  const g = fixture([[1, 0, 9, 1, -1, 1, 9, 0, 1]]);
  const [left, right] = buildNeighborPinchBridges(g);
  expect(left.firstGripSiteIndices).toEqual([0, 1]);
  expect(left.secondGripSiteIndices).toEqual([3, 4, 5]);
  expect(right.firstGripSiteIndices).toEqual([3, 4, 5]);
  expect(right.secondGripSiteIndices).toEqual([7, 8]);
  expect([left.firstGripShare, left.secondGripShare, right.firstGripShare, right.secondGripShare])
    .toEqual([1, .5, .5, 1]);
  const used = new Map<number, number>();
  for (const b of [left, right]) for (const [indices, share] of [
    [b.firstGripSiteIndices, b.firstGripShare], [b.secondGripSiteIndices, b.secondGripShare],
  ] as const) for (const cell of indices) used.set(cell, (used.get(cell) ?? 0) + share);
  expect([...used.values()]).toEqual([1, 1, 1, 1, 1, 1, 1]);
});

it("does not reserve grip for a rejected overlong connection or a leaf-footprint break", () => {
  const g = fixture([[0, 9, 0, 9, 0]]);
  g.sites[2].node.x = 50;
  g.sites[3].node.x = 51;
  g.sites[4].node.x = 52;
  const bridges = buildNeighborPinchBridges(g);
  expect(bridges).toHaveLength(1);
  expect([bridges[0].firstGripShare, bridges[0].secondGripShare]).toEqual([1, 1]);
  const split = fixture([[0, 9, 0, 9, 0]]);
  split.sites[1].node.mask = 0;
  const [bridge] = buildNeighborPinchBridges(split);
  expect([bridge.firstGripShare, bridge.secondGripShare]).toEqual([1, 1]);
});

it("partitions an overlapping stack's total grip across leaves and neighboring bridges", () => {
  const g = fixture([[0, 9, 0, 9, 0]]);
  g.sites.forEach(site => { site.node.mask = 7; });
  const used = new Map<number, number>();
  for (const b of buildNeighborPinchBridges(g)) for (const [indices, share] of [
    [b.firstGripSiteIndices, b.firstGripShare], [b.secondGripSiteIndices, b.secondGripShare],
  ] as const) for (const cell of indices) used.set(cell, (used.get(cell) ?? 0) + share / 3);
  expect([...used.keys()]).toEqual([0, 2, 4]);
  for (const share of used.values()) expect(share).toBeCloseTo(1, 14);
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import {env} from 'node:process';

const compiler = env.CLANG ??
  'C:/Users/arountre/AppData/Local/Android/Sdk/ndk/27.0.12077973/toolchains/llvm/prebuilt/windows-x86_64/bin/clang.exe';
type Scalar = (delta: number, t: number, E: number, P: number, Wv: number) => number;
type Probe = {
  pressure: Scalar; damage: Scalar; work: Scalar; dissipation: Scalar;
  stored: (delta: number, kappa: number, t: number, E: number, P: number, Wv: number) => number;
};
let directory: string;
let probe: Probe;
const material = [.24, 4, .35, .08] as const;

// Exercise the actual production C header, independently of the food kernel.
// CI without the project's optional WASM compiler reports this suite skipped.
describe.skipIf(!existsSync(compiler))('effective food compression envelope (compiled C)', () => {
  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'effective-food-envelope-'));
    const source = join(directory, 'probe.c');
    const output = join(directory, 'probe.wasm');
    writeFileSync(source, `#include "effectiveFoodEnvelope.h"
double pressure(double x,double t,double E,double P,double W){return effectiveEnvelopePressure(x,t,E,P,W);}
double damage(double x,double t,double E,double P,double W){return effectiveDamage(x,t,E,P,W);}
double work(double x,double t,double E,double P,double W){return effectiveEnvelopeWork(x,t,E,P,W);}
double dissipation(double x,double t,double E,double P,double W){return effectiveDamageDissipation(x,t,E,P,W);}
double stored(double x,double h,double t,double E,double P,double W){return effectiveStoredEnergy(x,h,t,E,P,W);}
`);
    execFileSync(compiler, ['--target=wasm32-unknown-unknown', '-O2', '-ffp-contract=off',
      '-fno-builtin', '-nostdlib', '-Wl,--no-entry', '-Wl,--export-all',
      '-I', resolve('src/wear'), source, '-o', output], { stdio: 'pipe' });
    const module = new WebAssembly.Module(new Uint8Array(readFileSync(output)));
    probe = new WebAssembly.Instance(module).exports as unknown as Probe;
  });
  afterAll(() => {
    if (!directory) return;
    const target = resolve(directory);
    if (!target.startsWith(`${resolve(tmpdir())}${sep}effective-food-envelope-`))
      throw new Error('Refusing cleanup outside the generated test directory');
    rmSync(target, { recursive: true, force: true });
  });

  it('is unilateral, continuous, bounded, and fully releases with the prescribed finite work', () => {
    const [t, E, P, W] = material;
    const peak = t * P / E, end = 2 * t * W / P;
    expect(probe.pressure(-1, ...material)).toBe(0);
    expect(probe.damage(0, ...material)).toBe(0);
    expect(probe.pressure(peak, ...material)).toBeCloseTo(P, 13);
    expect(probe.damage(end, ...material)).toBe(1);
    expect(probe.pressure(end, ...material)).toBe(0);
    expect(probe.work(10 * t, ...material)).toBeCloseTo(W * t, 13);
    expect(probe.dissipation(10 * t, ...material)).toBeCloseTo(W * t, 13);
    expect(probe.stored(10 * t, 10 * t, ...material)).toBe(0);
    expect(end).toBeLessThan(t);
    let previousDamage = 0, previousDissipation = 0;
    for (let i = 0; i <= 400; i++) {
      const delta = t * i / 400;
      const p = probe.pressure(delta, ...material), d = probe.damage(delta, ...material);
      const dissipation = probe.dissipation(delta, ...material);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(P + 1e-12);
      expect(d).toBeGreaterThanOrEqual(previousDamage - 1e-12);
      expect(d).toBeLessThanOrEqual(1);
      expect(dissipation).toBeGreaterThanOrEqual(previousDissipation - 1e-12);
      expect(probe.work(delta, ...material) - probe.stored(delta, delta, ...material))
        .toBeCloseTo(dissipation, 12);
      previousDamage = d; previousDissipation = dissipation;
    }
  });

  it('matches an independent traction quadrature and the damage-conjugate integral', () => {
    const [t, E, P, W] = material;
    const peak = t * P / E, end = 2 * t * W / P;
    const target = peak + .73 * (end - peak);
    const integrate = (intervals: number) => {
      let work = 0, damageWork = 0;
      const points = [0, peak, target];
      for (let branch = 0; branch < 2; branch++) {
        const start = points[branch], finish = points[branch + 1];
        for (let i = 1; i <= intervals; i++) {
          const a = start + (finish - start) * (i - 1) / intervals;
          const b = start + (finish - start) * i / intervals;
          work += .5 * (probe.pressure(a, ...material) + probe.pressure(b, ...material)) * (b - a);
          damageWork += .5 * E / t * ((a + b) / 2) ** 2 *
            (probe.damage(b, ...material) - probe.damage(a, ...material));
        }
      }
      return { work, damageWork };
    };
    const coarse = integrate(1000), fine = integrate(2000);
    const exactDamageWork = probe.dissipation(target, ...material);
    expect(fine.work).toBeCloseTo(probe.work(target, ...material), 12);
    // The midpoint approximation to integral Y(delta) dD has O(h^2) error,
    // although trapezoidal traction work is exact on each linear branch.
    // Check convergence rather than treating finite quadrature error as a
    // defect in the production envelope or loosening its target tolerance.
    expect((coarse.damageWork - exactDamageWork) / (fine.damageWork - exactDamageWork))
      .toBeCloseTo(4, 3);
    expect(fine.damageWork).toBeCloseTo(exactDamageWork, 8);
    expect((4 * fine.damageWork - coarse.damageWork) / 3).toBeCloseTo(exactDamageWork, 12);
  });

  it('has no healing or extra damage in an unloading/reloading loop', () => {
    const [t, E] = material;
    const maximum = .07, low = .01;
    const d = probe.damage(maximum, ...material);
    const unloading = .5 * (1 - d) * E / t * (low ** 2 - maximum ** 2);
    const energyChange = probe.stored(low, maximum, ...material) -
      probe.stored(maximum, maximum, ...material);
    expect(unloading).toBeCloseTo(energyChange, 13);
    expect(unloading + (-unloading)).toBe(0);
    expect(probe.stored(0, maximum, ...material)).toBe(0);
    expect(probe.work(maximum, ...material) + unloading - probe.stored(low, maximum, ...material))
      .toBeCloseTo(probe.dissipation(maximum, ...material), 13);
  });

  it('is invariant to splitting quadrature area and scales with physical thickness', () => {
    const [t, E, P, W] = material;
    const strain = .3, area = .25;
    const p = probe.pressure(strain * t, t, E, P, W);
    const work = probe.work(strain * t, t, E, P, W);
    expect(4 * (area / 4) * p).toBe(area * p);
    expect(4 * (area / 4) * work).toBe(area * work);
    expect(probe.pressure(3 * strain * t, 3 * t, E, P, W)).toBeCloseTo(p, 13);
    expect(probe.work(3 * strain * t, 3 * t, E, P, W)).toBeCloseTo(3 * work, 13);
  });

  it('handles the brittle-work limit and release exactly at zero gap', () => {
    const [t, E, P] = material;
    const peak = t * P / E;
    const brittleWork = P * P / (2 * E);
    expect(probe.pressure(peak, t, E, P, brittleWork)).toBeCloseTo(P, 13);
    expect(probe.damage(peak * (1 + 1e-10), t, E, P, brittleWork)).toBe(1);
    expect(probe.work(t, t, E, P, brittleWork)).toBeCloseTo(t * brittleWork, 13);
    expect(probe.damage(t, t, E, P, P / 2)).toBe(1);
    expect(probe.work(t, t, E, P, P / 2)).toBeCloseTo(t * P / 2, 13);
  });
});

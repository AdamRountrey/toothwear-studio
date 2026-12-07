import { describe, expect, it } from "vitest";
import { restoreRunSettings, type RestoredRunSettings } from "../src/wear/restoreRunSettings";
import { DEFAULT_FOOD_WAFER } from "../src/wear/foodWafer";
import { DEFAULT_REDUCED_FOOD_MATERIAL } from "../src/wear/reducedFoodMaterial";

const defaults = (): RestoredRunSettings => ({
  mode: "geometric", spacing: 0.5, unit: "u", autoOpen: false, contactSpread: 0, slidingWear: false,
  chipThickness: 0, upperWearShare: 0.8, increment: 0.5, stopMode: "contact", stopDistance: 5,
  jawMotion: "closing", targetPullDistance: 250, pullIncrement: 25, vegetation: null,
});
// Actual L004-fine settings: nested mode/spacing; vegetation is false rather than null.
const sweep = {
  settings: { mode: "geometric", spacing: 0.25, contactSpread: 0.75, chipThickness: 1.5,
    upperWearShare: 0.5, autoOpen: true, vegetation: false, increment: 0.25, stopMode: "total",
    stopDistance: 21.746647233897818 },
};

describe("restore run settings", () => {
  it("round-trips refined food sampling without treating effective pitch as a new base pitch",()=>{
    const settings={spacing:.5,foodContactResolution:"refined",jawMotion:"hinge",hinge:{distance:200,offset:-100},slidingWear:true,
      slidingBiteTarget:10,slidingForce:{targetTorque:160000,contactStiffness:47.2},upperWearShare:.5,reducedFood:"bundle"};
    const report={units:"mm",grid:{spacing:.25,nx:40,nz:20},settings};
    const first=restoreRunSettings(JSON.parse(JSON.stringify(report)),defaults())!;
    expect(first).toMatchObject({spacing:.5,foodContactResolution:"refined"});
    const second=restoreRunSettings(JSON.parse(JSON.stringify({...report,settings:{...settings,spacing:first.spacing}})),first)!;
    expect(second.spacing).toBe(.5);expect(second.foodContactResolution).toBe("refined");
    const {spacing,...gridOnlySettings}=settings;
    expect(restoreRunSettings({...report,settings:gridOnlySettings},first)!.spacing).toBe(.5);
    const {foodContactResolution,...olderSettings}=settings;
    expect(restoreRunSettings({...report,settings:olderSettings},first)!.foodContactResolution).toBe("standard");
    for(const reducedFood of ["bundle","dry"])
      expect(restoreRunSettings({...report,settings:{...settings,reducedFood}},first)!.foodContactResolution).toBe("refined");
    for(const value of [null,"adaptive",2,true])
      expect(()=>restoreRunSettings({...report,settings:{...settings,foodContactResolution:value}},first)).toThrow(/resolution/);
    expect(()=>restoreRunSettings({...report,settings:{...settings,reducedFood:undefined}},first)).toThrow(/Refined/);
  });
  it("round-trips every leaf material value and restores historical defaults for older reports", () => {
    const base = { jawMotion: "hinge", hinge: {distance: 200, offset: -100}, slidingWear: true,
      slidingBiteTarget: 10, slidingForce: {targetTorque: 160000, contactStiffness: 47.2},
      upperWearShare: .5, reducedFood: "bundle" };
    const reducedFoodMaterial = { abrasionCoefficientMm2PerN: 0, tearEnergyNPerMm: .7, tearStrengthMPa: 3,
      membraneModulusMPa: 42, compressionModulusMPa: 6, friction: .4, leafThicknessMm: .3,
      crushYieldMPa: .5, crushHardeningMPa: .8, maxPlasticStrain: .6, minimumThicknessFraction: .2,effectiveReleaseWorkMPa:.12 };
    const report = JSON.parse(JSON.stringify({units: "mm", settings: {...base, reducedFoodMaterial}}));
    const restored = restoreRunSettings(report, defaults())!;
    expect(restored.reducedFoodMaterial).toEqual(reducedFoodMaterial);
    expect(restored.reducedFoodMaterial).not.toBe(report.settings.reducedFoodMaterial);
    expect(restoreRunSettings({units: "mm", settings: base}, restored)!.reducedFoodMaterial)
      .toEqual(DEFAULT_REDUCED_FOOD_MATERIAL);
    expect(restoreRunSettings({units: "mm", settings: {...base, reducedFoodMaterial: {friction: .1}}}, restored)!.reducedFoodMaterial)
      .toEqual({...DEFAULT_REDUCED_FOOD_MATERIAL, friction: .1});
    const before = structuredClone(restored);
    for (const invalid of [null, [], "tough", {friction: -1}, {abrasionCoefficientMm2PerN: NaN},
      {tearEnergyNPerMm: Infinity}, {leafThicknessMm: 0}, {tearStrengthMPa: "2"}]) {
      expect(() => restoreRunSettings({units: "mm", settings: {...base, reducedFoodMaterial: invalid}}, restored)).toThrow();
      expect(restored).toEqual(before);
    }
  });
  it("round-trips effective food contact while preserving connected mechanics for old reports",()=>{
    const settings={jawMotion:"hinge",hinge:{distance:200,offset:-100},slidingWear:true,
      slidingBiteTarget:10,slidingForce:{targetTorque:160000,contactStiffness:47.2},upperWearShare:.5,
      reducedFood:"bundle",reducedFoodLaw:"effective",reducedFoodMaterial:{effectiveReleaseWorkMPa:.12}};
    const restored=restoreRunSettings(JSON.parse(JSON.stringify({units:"mm",settings})),defaults())!;
    expect(restored.reducedFoodLaw).toBe("effective");
    expect(restored.reducedFoodMaterial?.effectiveReleaseWorkMPa).toBe(.12);
    const {reducedFoodLaw,...legacy}=settings;
    expect(restoreRunSettings({units:"mm",settings:legacy},restored)?.reducedFoodLaw).toBe("connected");
    expect(()=>restoreRunSettings({units:"mm",settings:{...settings,reducedFoodLaw:"teleport"}},restored)).toThrow();
  });
  it("round-trips reproducible fresh-bundle variation and restores legacy fixed placement", () => {
    const base = { jawMotion: "hinge", hinge: {distance: 200, offset: -100}, slidingWear: true,
      slidingBiteTarget: 10, slidingForce: {targetTorque: 160000, contactStiffness: 47.2},
      upperWearShare: .5, reducedFood: "bundle", reducedFoodCenter: [4,29,-18] };
    const reducedBundleVariation = {enabled: true, seed: 4294967295};
    const report = JSON.parse(JSON.stringify({units: "mm", settings: {...base, reducedBundleVariation}}));
    const restored = restoreRunSettings(report, defaults())!;
    expect(restored).toMatchObject({...base, reducedBundleVariation});
    // Imports restore controls, not elapsed bite indices or worn surfaces.
    const legacy = restoreRunSettings({units: "mm", settings: base}, restored)!;
    expect(legacy.reducedBundleVariation).toEqual({enabled: false, seed: 1});
    expect(legacy).not.toHaveProperty("initialBiteIndex");
    for (const invalid of [null, [], {}, {enabled: "true", seed: 1},
      ...[-1, 1.5, 4294967296, Infinity, NaN, "1"].map(seed => ({enabled: true, seed}))]) {
      expect(() => restoreRunSettings({units: "mm", settings: {...base, reducedBundleVariation: invalid}}, restored)).toThrow();
    }
  });
  it("restores geometric hinge settings and preserves the translation default for earlier reports", () => {
    const hinge = { distance: 100, offset: -8 };
    const settings = { jawMotion: "hinge", hinge, startingGap: 0.1, stopDistance: 2.5, increment: 0.2 };
    const restored = restoreRunSettings({ settings }, defaults())!;
    expect(restored).toMatchObject(settings);
    expect(restoreRunSettings(sweep, restored)).toMatchObject({ jawMotion: "closing", hinge: undefined });
    for (const invalid of [{ distance: 0, offset: 3 }, { distance: 10, offset: null }, null])
      expect(() => restoreRunSettings({ settings: { ...settings, hinge: invalid } }, defaults())).toThrow(/hinge/i);
  });
  it("restores Gaussian contact spread for a hinge and defaults older hinge runs to exact contact", () => {
    const saved = { mode: "geometric", settings: { jawMotion: "hinge", hinge: { distance: 100, offset: 25 }, spacing: .25, contactSpread: .5, chipThickness: 0, vegetation: null } };
    const restored = restoreRunSettings(saved, defaults())!;
    expect(restored).toMatchObject(saved.settings);
    const { contactSpread, ...olderSettings } = saved.settings;
    expect(restoreRunSettings({ settings: olderSettings }, restored)?.contactSpread).toBe(0);
    for (const invalid of [{ contactSpread: 2 }, { chipThickness: 1 }, { vegetation: { direction: "+x", centerY: 0, thickness: 1, abrasionRate: .5, pullPerClosure: 1 } }])
      expect(() => restoreRunSettings({ settings: { ...saved.settings, ...invalid } }, defaults())).toThrow();
  });
  it("round-trips a starting gap and turns seating off for older JSON", () => {
    const current={...defaults(),startingGap:.5};
    expect(restoreRunSettings({settings:{...sweep.settings,startingGap:.1}},current)!.startingGap).toBe(.1);
    expect(restoreRunSettings({settings:{startingGap:0}},current)!.startingGap).toBe(0);
    expect(restoreRunSettings(sweep,current)!.startingGap).toBeNull();
    expect(restoreRunSettings({settings:{startingGap:null}},current)!.startingGap).toBeNull();
    for(const startingGap of [-.1,"0.1",Infinity])expect(()=>restoreRunSettings({settings:{startingGap}},current)).toThrow(/startingGap/);
  });
  it("restores tooth sliding wear for either closure and leaves older runs geometric", () => {
    const settings = { slidingWear: true, jawMotion: "hinge", hinge: { distance: 200, offset: -100 } };
    const restored = restoreRunSettings({ settings }, defaults())!;
    expect(restored).toMatchObject(settings);
    expect(restoreRunSettings({ settings: { slidingWear: true, jawMotion: "closing" } }, defaults())?.slidingWear).toBe(true);
    expect(restoreRunSettings(sweep, restored)?.slidingWear).toBe(false);
    for (const conflict of [{ jawMotion: "fixed" }, { contactSpread: .25 }, { chipThickness: .25 },
      { vegetation: { direction: "+x", centerY: 0, thickness: 1, abrasionRate: .1, pullPerClosure: 1 } }, { slidingWear: "true" }]) {
      expect(() => restoreRunSettings({ settings: { slidingWear: true, ...conflict } }, defaults())).toThrow(/sliding wear/i);
    }
  });
  it("restores the requested number of full sliding bites and keeps earlier closing-only reports on one stroke", () => {
    const current = { ...defaults(), slidingWear: true, slidingBiteTarget: 500 };
    const saved = { mode: "geometric", settings: { slidingWear: true, slidingBiteTarget: 1000, jawMotion: "closing" } };
    expect(restoreRunSettings(saved, current)?.slidingBiteTarget).toBe(1000);
    expect(restoreRunSettings({ version: 13, settings: { slidingWear: true } }, current)?.slidingBiteTarget).toBeUndefined();
    for (const slidingBiteTarget of [0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1, null, "25"])
      expect(() => restoreRunSettings({ settings: { slidingWear: true, slidingBiteTarget } }, current)).toThrow(/bite/i);
    expect(() => restoreRunSettings({ settings: { slidingBiteTarget: 2 } }, current)).toThrow(/sliding/i);
  });
  it("round-trips a force-controlled bite and resets older repeated bites to the local indentation limit", () => {
    const slidingForce = { targetForce: 5000, contactStiffness: 1000 };
    const repeated = { slidingWear: true, slidingBiteTarget: 100, stopMode: "total", stopDistance: 18 };
    const settings = { ...repeated, slidingForce, jawMotion: "hinge", hinge: { distance: 200, offset: -100 } };
    const restored = restoreRunSettings(JSON.parse(JSON.stringify({ settings })), defaults())!;
    expect(restored).toMatchObject(settings);
    expect(restoreRunSettings({ settings: repeated }, restored)?.slidingForce).toBeUndefined();
    for (const malformed of [null, [], {}, { ...slidingForce, targetForce: -1 }, { ...slidingForce, contactStiffness: 0 }, { ...slidingForce, targetForce: "5000" }, { targetForce: 1e-300, contactStiffness: 1e300 }])
      expect(() => restoreRunSettings({ settings: { ...repeated, slidingForce: malformed } }, restored)).toThrow();
    expect(() => restoreRunSettings({ settings: { slidingWear: true, slidingForce } }, defaults())).toThrow(/repeated/i);
  });
  it("restores head-on pressure wear only for compatible runs and turns it off in older reports", () => {
    const base = { slidingWear: true, slidingBiteTarget: 1000, slidingForce: { targetForce: 10000, contactStiffness: 1000 } };
    const headOnWear = { recessionFraction: 0.01, referencePressure: 93.5 };
    const restored = restoreRunSettings({ settings: { ...base, headOnWear } }, defaults())!;
    expect(restored.headOnWear).toEqual(headOnWear);
    expect(restoreRunSettings({ settings: base }, restored)?.headOnWear).toBeUndefined();
    for (const recessionFraction of [null, 0, -1, 1.1, "1"])
      expect(() => restoreRunSettings({ settings: { ...base, headOnWear: { recessionFraction } } }, defaults())).toThrow();
    for (const referencePressure of [0, "100", Infinity])
      expect(() => restoreRunSettings({ settings: { ...base, headOnWear: { ...headOnWear, referencePressure } } }, defaults())).toThrow();
    expect(() => restoreRunSettings({ settings: { slidingWear: true, slidingBiteTarget: 2, headOnWear } }, defaults())).toThrow();
  });
  it("restores one-sided torque and pressure in scan units and rejects ambiguous load targets", () => {
    const slidingForce = { targetTorque: 16000, contactStiffness: 47200 };
    const settings = { slidingForce, jawMotion: "hinge", hinge: { distance: 20, offset: -10 },
      slidingWear: true, slidingBiteTarget: 1000, stopDistance: 1.8, stopMode: "total",
      headOnWear: { recessionFraction: .01, referencePressure: 10000 } };
    expect(restoreRunSettings(JSON.parse(JSON.stringify({ units: "cm", settings })), defaults())).toMatchObject({ unit: "cm", ...settings });
    for (const invalid of [{ jawMotion: "closing" }, { slidingForce: { ...slidingForce, targetForce: 500 } },
      { slidingForce: { ...slidingForce, targetTorque: 0 } }])
      expect(() => restoreRunSettings({ units: "mm", settings: { ...settings, ...invalid } }, defaults())).toThrow();
    expect(() => restoreRunSettings({ units: "u", settings }, defaults())).toThrow(/units/);
  });
  it("restores the wafer mechanics and abrasion for a millimeter hinge torque run", () => {
    const load = { targetTorque: 160000, contactStiffness: 47.2 };
    const settings = { slidingForce: load, jawMotion: "hinge", hinge: { distance: 200, offset: -100 },
      slidingWear: true, slidingBiteTarget: 1000 };
    for (const foodWafer of [{ ...DEFAULT_FOOD_WAFER, abrasionCoefficient: 0 }, { ...DEFAULT_FOOD_WAFER, thickness: 1.75, bridgeSpan: 0 },
      { ...DEFAULT_FOOD_WAFER, motion: "lower-carried" as const }]) {
      const report = JSON.parse(JSON.stringify({ units: "mm", settings: { ...settings, foodWafer } }));
      const restored = restoreRunSettings(report, defaults())!;
      expect(restored.foodWafer).toEqual(foodWafer);
      expect(restoreRunSettings({ units: "mm", settings }, restored)?.foodWafer).toBeUndefined();
      expect(() => restoreRunSettings({ ...report, units: "cm" }, defaults())).toThrow(/millimeters/);
      expect(() => restoreRunSettings({ ...report, settings: { ...settings, foodWafer, slidingForce: undefined } }, defaults())).toThrow(/torque/);
      expect(() => restoreRunSettings({ ...report, settings: { ...settings, foodWafer: { ...foodWafer, yieldPressure: -1 } } }, defaults())).toThrow();
    }
  });
  it("restores every sweep control, including full-precision stop distance, from a different jaw motion", () => {
    const current = defaults();
    current.jawMotion = "fixed";
    const restored = restoreRunSettings(sweep, current)!;
    expect(restored).toMatchObject({ ...sweep.settings, vegetation: null, jawMotion: "closing" });
    expect(restored.upperWearShare * 100).toBe(50);
    expect(current).toMatchObject({ jawMotion: "fixed", spacing: 0.5, stopMode: "contact", stopDistance: 5 });
  });

  it("reads app-export mode, grid spacing and unit label", () => {
    const { mode, spacing, ...settings } = sweep.settings;
    const restored = restoreRunSettings({ mode, grid: { spacing, nx: 10, nz: 10 }, units: "mm", settings }, defaults())!;
    expect(restored).toMatchObject({ mode, spacing, unit: "mm", contactSpread: 0.75, chipThickness: 1.5, stopMode: "total" });
    expect(restoreRunSettings({ settings: {}, units: "native model units (unspecified)" }, defaults())!.unit).toBe("u");
  });

  it("leaves legacy pose-only reports' run controls untouched", () => {
    expect(restoreRunSettings({ setup: { upper: { translation: [1, 2, 3], rotationDegrees: [0, 20, 0] } } }, defaults())).toBeNull();
  });

  it("restores flexible fixed-jaw vegetation and manual pull settings", () => {
    const vegetation = { direction: "-z", centerY: 4.321, thickness: 9, abrasionRate: 0.06, pullPerClosure: 0,
      pathMode: "flexible", bendReach: 3, streamThickness: 2 };
    const restored = restoreRunSettings({ mode: "geometric", grid: { spacing: 0.5 }, settings: {
      jawMotion: "fixed", autoOpen: false, targetPullDistance: 120, pullIncrement: 7, heldClosure: 3, vegetation,
    }, snapshot: { closure: 3, vegetation: { pullDistance: 40 } } }, defaults())!;
    expect(restored).toMatchObject({ jawMotion: "fixed", vegetation, targetPullDistance: 120, pullIncrement: 7, autoOpen: false });
    // Prior progress is not a control value or a resumable checkpoint.
    expect(restored).not.toHaveProperty("heldClosure");
    expect(restored).not.toHaveProperty("snapshot");
  });

  it("uses the engine's thin straight-strand defaults for older vegetation reports", () => {
    const restored = restoreRunSettings({ settings: { vegetation: { direction: "+x", centerY: 0, thickness: 1,
      abrasionRate: 0, pullPerClosure: 2 }, targetPullDistance: null, pullIncrement: null } }, defaults())!;
    expect(restored.vegetation).toMatchObject({ pathMode: "straight", bendReach: 0, streamThickness: 0, abrasionRate: 0 });
    expect(restored.targetPullDistance).toBe(250);
    expect(restored.pullIncrement).toBe(25);
  });

  it.each([false, null])("disables vegetation when the JSON explicitly contains %s", vegetation => {
    const current = defaults();
    current.vegetation = { direction: "+x", centerY: 1, thickness: 2, abrasionRate: 0.02, pullPerClosure: 10 };
    expect(restoreRunSettings({ settings: { vegetation } }, current)!.vegetation).toBeNull();
  });

  it.each([
    { mode: "cycles", settings: { targetCycles: 10 } },
    { settings: { mode: "cycles", targetCycles: 10 } },
    { settings: { hingeOrigin: [-30, 20, 1], hingeAxis: [0, 0, 1], openingAngle: 12 } },
  ])("rejects retired upper-jaw hinge settings without changing the current setup", report => {
    const current = defaults(), before = structuredClone(current);
    expect(() => restoreRunSettings(report, current)).toThrow(/retired upper-jaw hinge/);
    expect(current).toEqual(before);
  });

  it.each([
    { spacing: 0 }, { spacing: "0.25" }, { increment: 0 }, { stopDistance: -1 }, { stopMode: "first" },
    { upperWearShare: 50 }, { autoOpen: "true" }, { contactSpread: 20 }, { chipThickness: 9 },
    { vegetation: true }, { jawMotion: "fixed", vegetation: null },
  ])("rejects invalid settings without mutating current controls: %j", invalid => {
    const current = defaults(), before = structuredClone(current);
    expect(() => restoreRunSettings({ settings: { ...sweep.settings, ...invalid } }, current)).toThrow();
    expect(current).toEqual(before);
  });

  it("rejects invalid or ambiguous mode declarations", () => {
    expect(() => restoreRunSettings({ ...sweep, mode: "cycles" }, defaults())).toThrow(/Conflicting/);
    expect(() => restoreRunSettings({ settings: { mode: "other" } }, defaults())).toThrow(/mode/);
  });

  it("rejects chipping combined with vegetation", () => {
    expect(() => restoreRunSettings({ settings: { ...sweep.settings, vegetation: {
      direction: "+x", centerY: 0, thickness: 1, abrasionRate: 0.01, pullPerClosure: 5,
    } } }, defaults())).toThrow(/cannot be combined/);
  });
});

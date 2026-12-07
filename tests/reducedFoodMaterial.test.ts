import {expect,it} from "vitest";
import {DEFAULT_REDUCED_FOOD_MATERIAL,normalizeReducedFoodMaterial,normalizeReducedFoodLaw,validateEffectiveFoodMaterial} from "../src/wear/reducedFoodMaterial";

it("restores historical defaults for missing properties and owns a separate copy",()=>{
  const defaults=normalizeReducedFoodMaterial();
  expect(defaults).toEqual({abrasionCoefficientMm2PerN:.0005,tearEnergyNPerMm:.35,tearStrengthMPa:2,
    membraneModulusMPa:28,compressionModulusMPa:4,friction:.25,leafThicknessMm:.24,
    crushYieldMPa:.35,crushHardeningMPa:.6,maxPlasticStrain:.72,minimumThicknessFraction:.12,effectiveReleaseWorkMPa:.08});
  const input={tearEnergyNPerMm:.7,abrasionCoefficientMm2PerN:0};
  const changed=normalizeReducedFoodMaterial(input);
  input.tearEnergyNPerMm=5;
  expect(changed).toEqual({...defaults,tearEnergyNPerMm:.7,abrasionCoefficientMm2PerN:0});
  defaults.friction=0;
  expect(DEFAULT_REDUCED_FOOD_MATERIAL.friction).toBe(.25);
});

it("bounds the effective release envelope by elastic peak work and physical food thickness",()=>{
  for(const effectiveReleaseWorkMPa of [.04,.08,.16])
    expect(()=>validateEffectiveFoodMaterial(normalizeReducedFoodMaterial({effectiveReleaseWorkMPa}))).not.toThrow();
  for(const effectiveReleaseWorkMPa of [.001,.2])
    expect(()=>validateEffectiveFoodMaterial(normalizeReducedFoodMaterial({effectiveReleaseWorkMPa}))).toThrow(/work/);
  expect(()=>validateEffectiveFoodMaterial(normalizeReducedFoodMaterial({crushYieldMPa:0}))).toThrow(/pressure/);
  expect(normalizeReducedFoodLaw()).toBe("connected");
  expect(normalizeReducedFoodLaw("effective")).toBe("effective");
  expect(()=>normalizeReducedFoodLaw("unknown")).toThrow();
});

it.each([null,[],1,"plant",{friction:-1},{leafThicknessMm:0},{tearStrengthMPa:NaN},
  {tearEnergyNPerMm:Infinity},{membraneModulusMPa:0},{compressionModulusMPa:-1},
  {abrasionCoefficientMm2PerN:".001"},{crushYieldMPa:-1},{crushHardeningMPa:-1},
  {maxPlasticStrain:0},{maxPlasticStrain:1},{minimumThicknessFraction:0},{minimumThicknessFraction:1.1}])
  ("rejects invalid food properties: %j",input=>{
    expect(()=>normalizeReducedFoodMaterial(input)).toThrow(/must be/);
  });

it("accepts nonabrasive food, frictionless contact and zero crush yield/hardening",()=>{
  const input={abrasionCoefficientMm2PerN:0,friction:0,crushYieldMPa:0,crushHardeningMPa:0};
  expect(normalizeReducedFoodMaterial(input)).toMatchObject(input);
});

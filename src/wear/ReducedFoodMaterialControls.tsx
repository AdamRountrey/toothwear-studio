import { useId } from "react";
import { DEFAULT_REDUCED_FOOD_MATERIAL, type ReducedFoodMaterial, type ReducedFoodLaw } from "./reducedFoodMaterial";

interface Props {
  value: ReducedFoodMaterial;
  onChange: (value: ReducedFoodMaterial) => void;
  disabled: boolean;
  started: boolean;
  error: string;
  law?: ReducedFoodLaw;
}

export function ReducedFoodMaterialControls({value, onChange, disabled, started, error,law="connected"}: Props) {
  const id = useId();
  function field(key: keyof ReducedFoodMaterial, label: string, unit: string, help: string, scale = 1, max?: number) {
    const description = `${id}-${key}`;
    return <div className="wear-food-material-field" key={key}>
      <label className="wear-field"><span>{label}</span><div className="wear-number">
        <input type="number" value={Number.isFinite(value[key]) ? value[key] * scale : ""}
          min={0} max={max} step="any" disabled={disabled} aria-describedby={description}
          onChange={event => onChange({...value, [key]: event.target.value === "" ? NaN : Number(event.target.value) / scale})}/>
        <small>{unit}</small>
      </div></label>
      <p className="wear-note" id={description}>{help}</p>
    </div>;
  }
  return <details className="wear-run-details" open>
    <summary>Material properties</summary>
    <p className="wear-note">These properties apply to all three fresh leaf pieces and both tooth rows. Values are saved with the run settings.</p>
    {field("abrasionCoefficientMm2PerN", "Abrasiveness · wear coefficient", "mm²/N",
      "Tooth volume removed per unit of normal force × sliding distance. Higher values cause more food abrasion for the same contact. Zero keeps food mechanics but turns off food abrasion; direct tooth wear remains.")}
    {law==="effective" ? <>
      {field("crushYieldMPa","Peak food resistance","MPa",
        "Normal resistance before the effective food layer begins to lose load-bearing support. This is an effective compression parameter, not tensile strength.")}
      {field("effectiveReleaseWorkMPa","Work to release food contact","N·mm/mm³",
        "Nominal normal loading work per initial food volume for complete release in flat, frictionless compression. Sloped, frictional contacts also exchange shear work. Higher values sustain food contact over more compression. Released food is represented as outside the load-bearing patch; its fragment trajectory is not calculated. The default is provisional.")}
      {field("compressionModulusMPa","Compression modulus","MPa",
        "Initial elastic resistance to compression. Together with peak resistance and release work, this sets where the resistance curve peaks and reaches zero.")}
      {!error&&<p className="wear-note">Peak resistance at {(100*value.crushYieldMPa/value.compressionModulusMPa).toFixed(1)}% compression; complete effective release at {(200*value.effectiveReleaseWorkMPa/value.crushYieldMPa).toFixed(1)}%. These fractions use the initial local food thickness.</p>}
    </> : <>{field("tearEnergyNPerMm", "Toughness · tear energy", "N/mm",
      "Target energy per fracture area in the tear law. Higher values can keep a stretched connection intact longer after damage begins; they do not directly increase abrasiveness. Low values can produce abrupt tearing.")}
    {field("tearStrengthMPa", "Tensile strength", "MPa",
      "Tensile stress at which a connection starts to tear. Higher values allow more tension before damage begins.")}</>}
    {field("friction", "Tooth–food friction", "",
      "Limits how strongly teeth grip the food before it slips. Higher values allow more grip. Zero removes frictional grip but does not turn off abrasion from loaded sliding; use zero abrasiveness for that.")}
    {field("leafThicknessMm", "Thickness of each leaf", "mm",
      "Initial thickness of one piece. Overlapping pieces add their thicknesses. Thicker food engages earlier and changes the available compression travel.")}
    {law==="connected"&&<details className="wear-run-details"><summary>Advanced stiffness and compression</summary>
      {field("membraneModulusMPa", "Tensile modulus", "MPa",
        "Resistance to stretching before tearing. A higher modulus builds more tension for the same elastic strain.")}
      {field("compressionModulusMPa", "Compression modulus", "MPa",
        "Initial resistance to squeezing the food. Higher values build pressure faster for the same compression and also increase the model’s elastic shear stiffness.")}
      {field("crushYieldMPa", "Crush yield pressure", "MPa",
        "Pressure at which permanent compression begins. Below this threshold the food compresses elastically.")}
      {field("crushHardeningMPa", "Crush hardening modulus", "MPa",
        "How quickly the pressure needed for further permanent compression rises. Zero removes this hardening.")}
      {field("maxPlasticStrain", "Maximum permanent compression", "%",
        "Maximum permanent thickness loss as a fraction of the starting thickness. This also sets the compression scale used by the food-escape rule. Use a value above 0 and below 100%.", 100, 100)}
      {field("minimumThicknessFraction", "Residual thickness threshold", "%",
        "Fraction of starting thickness where compression adds densified-food resistance. Also sets the residual leaf thickness used to check whether connecting strips fit between teeth. Use a value above 0 and at most 100%.", 100, 100)}
    </details>}
    {error && <p className="wear-warning" role="alert">{error}</p>}
    <button type="button" className="wear-text-button" disabled={disabled}
      onClick={() => onChange({...DEFAULT_REDUCED_FOOD_MATERIAL})}>Restore material defaults</button>
    <p className="wear-note">Experimental inputs. The food abrasion coefficient is not calibrated to Camarasaurus; increasing toughness does not necessarily increase tooth wear.</p>
    {started && <p className="wear-note">Use Reset to unworn teeth above to change material properties.</p>}
  </details>;
}

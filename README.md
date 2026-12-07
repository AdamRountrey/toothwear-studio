# Toothwear Studio

**Experimental — not for research use. Simulated wear has not been validated.**

[Open Toothwear Studio](https://adamrountrey.github.io/toothwear-studio/)

A browser application for exploring mutual toothrow wear during closure and optional abrasion from vegetation sliding between the teeth. This standalone repository contains the toothwear application only.

**Contact mechanics check:** open **Inspect → Contact mechanics check** for an isolated WASM diagnostic. It compares a coupled elastic pressure patch against the analytical Hertz solution and an archived three-tooth scan at two resolutions. Force and material modulus are adjustable; results can be downloaded. It does not change the current wear run. The smooth benchmark passes, but scanned peak pressures remain resolution-sensitive and are not connected to production wear. This diagnostic is not a calibrated whole-jaw, food, enamel-fracture, or research model.

To import a sweep candidate or saved run, load its original models and row type, then open **Setup → Restore a saved setup** and choose its JSON. The import restores saved row poses, crown angles and spacing, grid settings, wear controls, jaw motion, and stopping conditions. Choose **Continue to Run**, then **Prepare wear grid** to start from unworn geometry. Older pose-only files restore only the poses.

## Use

**Setup** defines the geometry, bite model, jaw motion and wear settings. **Run** prepares the grid and controls execution. **Inspect** provides result displays, previews and exports.

In **Setup → Bite model**, choose **Standard tooth wear**, then use **Setup → Jaw motion** to select **Translate along Y**, **Lower jaw hinge**, or **Hold jaw fixed**. With hinged closure selected, **Setup → Jaw motion → Hinge position & motion preview** contains the joint position and closing-motion controls. All hinged bite models rotate the lower row about the transverse Z axis while the upper row stays fixed. Set its horizontal distance behind the rear lower tooth (toward −X) and its vertical offset (positive is up). The default distance is 100 units for the supplied millimetre-scale teeth, and the default offset is zero. Crown arrays use the centre of the rearmost lower crown as the landmark. For an imported complete row the app estimates the landmark from its posterior and upper bounds. The hinge guide shows where the joint is placed.

**Setup → Jaw motion → Closure limit and reference** sets maximum travel and whether it is measured from the prepared pose or from initial contact. This also defines the setup motion-preview range; a force, torque or contact limit can reverse a simulated bite sooner. Scrubbing the preview changes only the displayed pose and preserves current wear. Editing the hinge after a run has started requires resetting to unworn teeth. **Inspect → Jaw motion preview** remains available for prepared hinged models so worn facets can be viewed through the bite motion without resetting them.

**Start near first contact**, under **Setup → Grid resolution and starting position**, positions the rows before wear begins. The default clearance is 0.1 units of travel before the first sampled contact. During Y closure the upper row translates. During hinged closure the lower row rotates, and clearance, increments and stopping distances are measured as arc travel at the rear landmark. A rear travel of 10 mm at a hinge radius of 100 mm rotates the jaw by 5.73°. A point twice as far from the hinge travels 20 mm during the same rotation.

Both closing methods track solid intervals along the path of each tooth. At zero contact spread, opposing surfaces wear when they meet on the same sampled path. In hinge mode each sample follows a circle, and removed volume accounts for its radius. To enable a broader footprint, enter a positive **Gaussian contact spread σ** under **Setup → Grid resolution and starting position** with standard geometric wear selected, then prepare the wear grid. Opposing material on nearby arcs can wear when their angular intervals overlap during closure. The first-contact readout still refers to direct contact along a single arc.

1. In **Setup**, choose **Use six-crown arrays** (two single crowns, approximately 61 MB), **Use fixed tooth rows** (two complete rows, approximately 96 MB), or **Import STL or PLY files**. Imported meshes are processed in your browser. Choose the matching **Mesh contents** when importing.
2. Choose **Whole upper row** or **Whole lower row** above the model to position the teeth. Open **Row alignment and crown angles** to adjust a crown array. Selecting **Each upper crown** or **Each lower crown** applies the same rotation about each tooth’s own center. The **Pitch**, **Roll**, and **Yaw** rings use the same axes as the sliders. If the app flags intersecting crowns, choose **Space teeth to clear**.
3. Select the simulation in **Setup → Bite model**, configure **Jaw motion**, and choose the wear rule and force/torque settings in **Setup → Tooth contact and wear**. Then select **Continue to Run**, choose **Prepare wear grid**, and use **Run wear**, **Run bites**, or **Run vegetation**. **Number of bites** and fixed-jaw **Total pull distance** remain in Run so an existing run can be extended.
4. For vegetation abrasion with the jaws held still, choose **Setup → Jaw motion → Hold jaw fixed**. Configure the band, bundle size, path and abrasion under **Setup → Sideways vegetation settings**, and the step size under **Setup → Jaw motion → Vegetation pull increment**. Set total pull distance in Run. With translating jaws, **Run → Manual vegetation pull** adds a chosen pull at the current jaw position without advancing closure.
5. In **Inspect**, show either row on its own, overlay the unworn teeth, adjust **Lighting and shading**, or examine vegetation paths, sliding contacts and removed-volume totals. **Jaw motion preview** moves prepared hinged rows for inspection while preserving wear. Use **Export wear results** for worn PLYs and run measurements. **Export unworn setup** saves the full-resolution configured geometry and is also available in Setup.

Fast geometric wear is the default. Repeated lower-jaw bites are available with sliding wear enabled and in both matched food-model conditions. These approximations are not calibrated biological wear models and must not be used as scientific evidence.

For millimetre scans, **Effective food contact + direct tooth wear** and **Direct tooth wear only (no food)** use the same hinged bite and torque limit. Both accumulate direct wear where teeth slide against each other under load during closure and reopening. Food also carries load and can abrade either row. The no-food control has zero food abrasion. After a bite, use **Inspect → Wear by source** to view each contribution.

**Effective food contact** uses fresh food each bite and a local compression-and-release law implemented in WASM. Initial stiffness builds normal resistance to a peak, after which irreversible damage progressively removes load-bearing support. The same damage factor applies to the balanced normal and shear contacts. Coulomb friction determines irreversible slip, and food abrasion is the integral of normal force times sliding distance, multiplied by the abrasion coefficient, separately on each row. The direct tooth-wear law is unchanged. Both food and direct contact contribute to the stopping torque.

Set abrasiveness, peak food resistance, release work, compression modulus, friction and leaf thickness under **Setup → Material properties**. Settings are included in run JSON. Release work is the nominal normal loading work per initial food volume in flat, frictionless compression; inclined contacts also exchange shear work. Its default is provisional, not a calibrated leaf fracture energy. Released support is treated as outside the load-bearing patch without resolving fragment motion. Neighboring leaf tension and whole-sheet deformation are omitted. The preview shows sampled local contact support and initial food outlines; shrinking discs indicate support loss rather than tracked fragments. Numerical energy accounting, jaw-step checks and short repeated-bite tests do not establish biological wear rates or fossil-like facet accuracy.

**Connected leaf bundle · diagnostic** retains the older tensile connections and routing calculation. Older saved settings without a food-law field restore this mode. Connected strips follow collision-checked paths between the nominal tooth surfaces. If a required path becomes unrepresentable, the incomplete bite is rejected without committing its wear or consuming its fresh bundle; previously completed bites remain available for inspection. The torque target may not have been reached. A blocked path is not proof of tearing, escape or a physical jam. Such attempts must not be compared with completed torque-limited bites as equivalent conditions.

Both laws have explicit local food-energy accounting. The connected diagnostic also represents tensile strips using an elastic span in series with a localized cohesive crack. Sudden elastic release, separation relaxation and routing failures do not themselves add abrasion. These checks establish consistency of the represented terms, not a complete model of food transport or tooth-material fracture energy.

### Optional tooth sliding wear

With **Standard tooth wear** selected in Setup, open **Setup → Tooth contact and wear → Tooth contact and sliding wear** and enable **Use tooth-to-tooth sliding wear** for straight or hinged closure. Choose its stroke and reopening condition there. The matched food models instead show **Bite torque and contact stiffness** in the same Setup section. Continue to Run and choose **Prepare wear grid** to apply the selected rule. Sliding wear uses direct contact with Gaussian spread, chipping, and vegetation off.

An inclined contact can slide during ordinary jaw closure. The solver estimates a shared contact normal from the neighboring opposing surfaces, projects the local jaw motion onto that surface, and accumulates permanent wear from the distance traveled under load. For a hinge it uses the actual radius of each contact. A head-on contact can compress elastically with zero permanent loss. The upper wear share divides the permanent loss between the teeth.

At the edge of a contact patch, upper and lower surfaces can extend in different directions. Where shared grid samples run out, the solver estimates the missing slope on each tooth from its neighboring surface or the triangle intersected by the original sampling path.

Pressure is estimated from local compression. The wear rule assigns unit relative pressure at a combined normal compression of 0.25 model units. At that pressure, one unit of sliding removes one unit of combined normal depth. By default, closure reverses when a contact reaches 0.5 model units of normal compression, a material layer runs out of room to compress, or the jaw reaches its maximum closure.

**Repeated bites** defaults to 100 when you enable sliding wear. Set maximum closure in **Setup → Jaw motion** and the desired bite count in **Run**. The jaw closes to that distance or to the contact limit, then returns to its prepared opening. Sliding during reopening can continue to remove material while the surfaces are still compressed. Once they separate, wear ceases until the next contact. Each bite acts on the worn surfaces left by its predecessor. The app displays completed bites at the reopened pose, reports peak closure and permanent loss, and allows pausing and resuming between bites. A full bite that changes no material ends an otherwise identical run early. Model bite counts have no calibration to biological bite counts.

For a **total bite force** stop, select that reopening condition under **Setup → Tooth contact and wear** and set the force target in newtons and contact stiffness in N per cubic model unit. Maximum closure remains under **Setup → Jaw motion**. The solver multiplies stiffness by normal compression and contact area at each contacting patch. It sums those force magnitudes across the tooth row, counting each upper–lower contact once. The jaw reopens at the first crossing of the target, at maximum closure, or when a thin material layer runs out of room to compress. The last bite reports the force at reversal even if closure ended below target. This measures total normal contact load; the separate one-sided hinge-torque option additionally uses contact directions and lever arms.

The force target and stiffness are experimental model settings. Doubling both leaves the bite path and wear unchanged because the relative-pressure wear rule stays fixed. A new tooth model with a different length scale needs its own stiffness interpretation.

Choose **Single closing stroke** under **Setup → Tooth contact and wear** to inspect the loaded endpoint as in the earlier sliding solver. In **Inspect**, select **Show unloaded worn surfaces** and hide one row to inspect permanent facets at that pose. Worn PLYs always use unloaded surfaces. A repeated-bite export uses the prepared opening and includes all accumulated wear.

## Crown angles and saved setups

Pitch and roll describe the estimated crown long axis relative to the occlusal plane: **90° is perpendicular; 0° is parallel**. Pitch is the along-row projection and roll is the across-row projection, with separate lean-direction selectors. The long axis joins cross-section area centers at 20% and 80% of the unworn source crown height. Whole-row rotation is included; the reference plane remains perpendicular to the Y closure direction. The sliders support 0–90°, including horizontal poses.

Pitch, roll, and yaw each have a numeric degree input beside the slider. Type a value, then press **Enter**, **Tab**, or click away to apply it; **Escape** cancels typing. Pitch and roll accept 0–90° and yaw accepts −180–180°, including decimals. Empty or out-of-range entries show an error without moving the crowns. Typed values use the same rotation behavior, lean directions, row linking, and matching gizmo ring as the sliders. Slider and gizmo edits update the numeric readouts.

**Yaw is axial spin about the tooth's own estimated long axis. At pitch = roll = 90°, yaw 0° aligns the cutting-edge heading with the projected toothrow.** Positive yaw uses upper −L and lower +L, so both turn in the same spatial direction when upright (right-handed about world +Y). Changing yaw leaves pitch, roll, and true 3D inclination unchanged. Changing crown pitch, roll, or their lean directions preserves yaw. Its −180–180° value uses a swing–twist decomposition of the local crown rotation, with a fixed offset calibrated from the upright, edge-aligned pose. That offset is fixed for a source and whole-row pose: crown tilts do not re-measure the top-view edge heading as yaw. Whole-row tilts can change the calibration because the upright reference and projected jawline change relative to the source. Pitch/roll edits move the long axis in the jaw/occlusal frame, then retain its axial twist: roll tilts it about the projected jawline and pitch about the across-row axis. Those two projected inclinations can affect one another. The zero reference is undefined at an exact 180° reversal of the source long axis, a vertical jawline, or a missing transverse edge direction; the named controls reject those exceptional poses. Use Free X/Y/Z to leave them. The free local-X/Y/Z gizmo remains unconstrained and can change all three readings.

**Cutting-edge heading along the jaw** is a separate readout from the middle crown section viewed from above. It is not the yaw control and can change during axial spin. Its zero aligns the projected edge with the jawline; it may differ from the multi-section angle used to name matrix presets. Saved poses and matrix presets are unchanged, so a preset named for 13° edge obliquity need not display 13° axial yaw. These are geometric proxies, not annotated anatomical measurements.

**Same upper/lower pitch, roll & yaw** is an optional checkbox above the angle sliders in **Setup → Row alignment and crown angles**. It starts off. Enabling it copies the selected row's displayed angles and lean directions to the other row; subsequent slider, named-ring, or Free X/Y/Z edits on either row update both. Each row retains its existing tip-up/tip-down orientation, normally upper down and lower up. The matching uses each crown's measured long axis and each row's pose, so the underlying source X/Y/Z rotations usually differ. The table shows both rows' resulting angles. Whole-row rotations also update the opposing crowns to keep the displayed angles matched; translations and row bases remain independent. Disabling the link leaves both poses as they are. Spacing checks still run after either crown pose changes. Run JSON records `setup.crowns.linkAngles`; older reports and freshly loaded models/presets default to unlinked. Reset restores the link setting recorded at the last successful preparation. Restoring a linked report uses its upper angles for both rows.

Run JSON also records `setup.crowns.yawConvention: "upright-edge-aligned-v1"`. Reports linked under the older source-zero convention restore their exact stored poses with linking turned off; the status message explains this. Re-enable the link to match the newly calibrated angles. Saved rigid poses and matrix presets are not reoriented by this change; their displayed yaw can differ from older versions.

Tooth spacing is checked after crown rotations. If crowns intersect or separation is not certified, use **Space teeth to clear** before preparation. This checks crowns within each row, excluding their shared support base.

While rotating a crown array or a whole row of crown copies, the selected tooth carries a direction marker. X/Y/Z are its original mesh-local axes, gold **L** is the estimated long axis used for pitch/roll and the axis of yaw spin, and pink **E** is the estimated cutting-edge direction. These source directions are fixed when the original crown is loaded and rotate with the tooth; they are not re-estimated during rotation or wear. Under axial yaw, L stays fixed while the crown and E turn around it. The arrows share the crown pivot for clarity and do not trace anatomical edges. The gray patch shows the fixed world-XZ occlusal reference orientation; its display position follows the selected tooth, and it is not a fitted contact surface. Whole-row rotation changes the projected jawline direction but never tilts this reference plane. The named crown ring uses the selected slider's axis: pitch about the across-row direction, roll about the projected jawline, and yaw about L. A tilted L need not be perpendicular to the pitch/roll axes, so one named ring is shown at a time. Pitch/roll drags preserve axial yaw, cross upright by changing lean direction, and stop at horizontal like their sliders. The source X/Y/Z arrows are ring axes only in **Free X/Y/Z** mode. **Done** hides the markers.

Direct links load and prepare fresh unworn setups; click **Run wear** to begin:

- [Hinged closure with 65° pitch, 40° roll, −7° yaw and upper X −10](https://adamrountrey.github.io/toothwear-studio/?preset=hinge-65-40-m7-xm10). The hinge is 200 units behind and 100 below the rear lower tooth. The run uses exact contact and 18 units of rear-tooth arc travel. [View the alignment sweep and wear maps](https://adamrountrey.github.io/toothwear-studio/experiments/hinge-alignment-minus100-2026-11-24/).
- [Y13-S083](https://adamrountrey.github.io/toothwear-studio/?preset=y13-s083)
- [S128](https://adamrountrey.github.io/toothwear-studio/?preset=s128)
- [Non-imbricated crown arrays](https://adamrountrey.github.io/toothwear-studio/?preset=non-imbricated)

Fast contact supports a Gaussian footprint specified in model units. It reaches up to three sigma sideways, with a maximum radius of 16 grid cells. In hinge mode, the footprint spans adjacent radii and positions along the hinge axis. Exact overlap removal still prevents interpenetration on each sampled path. For example, sigma 0.75 reaches 2.25 model units. Wider footprints cost more at a given grid pitch.

`Thin-wall chipping` is optional and off at zero. With vegetation off, it trims narrow caps only to nearby tooth-contact wear depth. Width is measured along grid X and Z, making this an orientation- and resolution-dependent geometric approximation, not a fracture calculation. Chipping runs on fixed closure ticks, creates no subdivisions, and its volume is reported separately from tooth-contact abrasion. A threshold of 1.5 at pitch 0.5 is a useful experimental comparison. Rebuild after changing either control. These fast calculations run on the CPU worker; GPU vegetation features remain separate.

The app uses WebGPU where supported, with a CPU fallback. Choose the backend under **Setup → Advanced computation**; **Run → Performance** reports active stages and timings. Computation runs locally in the browser. Large meshes, finer grids, and vegetation bundles can increase memory use and processing time.

Crown arrays start with six teeth spaced along X, a half-pitch upper stagger, and rectangular bases. Both whole-row poses and linked crown rotations are recorded in run JSON and retained by Reset. The supplied crown filenames are opposite to their physical Y placement; the higher crown is assigned upper, and **Swap** remains available. Large tilts can expose the embedded crown ends or separate crowns from their base; these controls do not model gums or tooth sockets.

## Develop

Use Node.js 22 and pnpm 10.11.0:

```sh
npm install --global pnpm@10.11.0
pnpm install --frozen-lockfile
pnpm dev
```

```sh
pnpm test
pnpm build
pnpm preview
```

The production build is written to `dist/`. It contains one app entry point, its worker/assets, and the example row and crown models. Relative asset URLs support GitHub Pages repository paths.

## Publish

GitHub Pages uses the **GitHub Actions** publishing source. Pushing to `main` runs the tests, builds the app, and deploys `dist/` through `.github/workflows/pages.yml`.

Example meshes are fetched when their load/build button is selected. A saved-setup link also downloads the two crown models automatically (approximately 61 MB). The default page does not download meshes until requested.

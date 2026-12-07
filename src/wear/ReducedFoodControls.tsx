import {useEffect, useState} from "react";
import {Pause, Play} from "lucide-react";
import type {ReducedFoodPreview} from "./reducedFoodPreview";
import "./reducedFoodControls.css";

interface Props {
  preview: ReducedFoodPreview;
  frameIndex: number;
  onFrame: (index: number) => void;
  showBundle: boolean;
  onShowBundle: (show: boolean) => void;
  showStrips: boolean;
  onShowStrips: (show: boolean) => void;
  xray: boolean;
  onXray: (show: boolean) => void;
}

export function ReducedFoodControls({preview, frameIndex, onFrame, showBundle, onShowBundle,
  showStrips, onShowStrips, xray, onXray}: Props) {
  const [playing, setPlaying] = useState(false);
  const frame = preview.frames[frameIndex];
  const last = preview.frames.length - 1;
  const reversal = preview.frames.findIndex(value => value.phase === "opening") - 1;
  const reversalIndex = reversal >= 0 ? reversal : last;
  const phase = frameIndex === 0 ? "Open" : frameIndex === last ? "Reopened"
    : frameIndex === reversalIndex ? preview.routingLimited ? "Path limit" : "Bite reversal" : frame.phase === "closing" ? "Closing" : "Opening";

  useEffect(() => {
    if (!playing) return;
    let animation: number;
    const started = performance.now();
    const start = preview.initialClosureMm;
    const span = Math.max(Number.EPSILON, preview.stopClosureMm - start);
    // Sampled states may be unevenly spaced. Play at constant reference jaw
    // speed while retaining the actual accepted state at each display frame.
    const progress = preview.frames.map(value => value.phase === "closing"
      ? (value.closureMm - start) / (2 * span)
      : .5 + (preview.stopClosureMm - value.closureMm) / (2 * span));
    function tick(now: number) {
      const fraction = Math.min(1, (now - started) / 6000);
      let nearest = 0;
      while (nearest < last && progress[nearest + 1] <= fraction) nearest++;
      onFrame(fraction === 1 ? last : nearest);
      if (fraction === 1) setPlaying(false);
      else animation = requestAnimationFrame(tick);
    }
    animation = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animation);
  }, [playing, preview, last, onFrame]);

  function seek(index: number) {
    setPlaying(false);
    onFrame(index);
  }

  return <div className="wear-food-controls" role="group" aria-label="Leaf bundle bite preview">
    {preview.routingLimited && <p className="wear-warning" role="status"><strong>Food path representation limit.</strong> This preview uses the last valid closing pose. The target torque was not necessarily reached. The path approximation could not continue around the teeth; this does not establish a physical jam or tear.</p>}
    <p className="wear-note"><strong>{preview.bundleBiteNumber === undefined ? "Next bite" : `Next bite ${preview.bundleBiteNumber}`}</strong>
      {preview.bundleVaried ? ` · Varied placement · seed ${preview.bundleSeed}` : " · Fixed placement"}</p>
    <div className="wear-motion-title">
      <strong>{phase} · {frame.closureMm.toFixed(2)} mm</strong>
      <button type="button" className="wear-secondary" aria-label={playing ? "Pause bundle preview" : "Play bundle preview"}
        onClick={() => { if (!playing) onFrame(0); setPlaying(value => !value); }}>
        {playing ? <Pause size={13}/> : <Play size={13}/>}{playing ? "Pause" : "Play bite"}
      </button>
    </div>
    <input aria-label="Scrub leaf bundle bite" aria-valuetext={`${phase}, ${frame.closureMm.toFixed(2)} mm closure`}
      type="range" min={0} max={last} step={1} value={frameIndex} onChange={e => seek(Number(e.target.value))}/>
    <div className="wear-motion-actions">
      <button type="button" className="wear-text-button" onClick={() => seek(0)}>Open</button>
      <button type="button" className="wear-text-button" onClick={() => seek(reversalIndex)}>{preview.routingLimited ? "At path limit" : "At reversal"}</button>
      <button type="button" className="wear-text-button" onClick={() => seek(last)}>Reopened</button>
    </div>
    <div className="wear-food-toggles">
      <label className="wear-check"><input type="checkbox" checked={showBundle} onChange={e => onShowBundle(e.target.checked)}/>Bundle and outlines</label>
      {preview.foodLaw!=="effective"&&<label className="wear-check"><input type="checkbox" checked={showStrips} onChange={e => onShowStrips(e.target.checked)}/>Tensile strips</label>}
      <label className="wear-check"><input type="checkbox" checked={xray} onChange={e => onXray(e.target.checked)}/>See through teeth</label>
    </div>
    <dl className="wear-food-metrics">
      <div><dt>Hinge resistance</dt><dd>{frame.torqueNm.toFixed(2)} N·m</dd></div>
      <div><dt>Food load · upper / lower</dt><dd>{frame.upperFoodN.toFixed(1)} / {frame.lowerFoodN.toFixed(1)} N</dd></div>
      {preview.foodLaw==="effective" ? <div><dt>Effective contact support</dt><dd>Compression and irreversible release</dd></div> : preview.transport?.mode === "retained"
        ? <div><dt>Sampled material retained</dt><dd>{preview.transport.retainedReferenceVolumeMm3.toFixed(2)} mm³</dd></div>
        : <div><dt>Legacy material removal</dt><dd>{frame.escapedMm3.toFixed(3)} mm³</dd></div>}
    </dl>
    {preview.foodLaw!=="effective" && frame.bridgeStats && <details className="wear-run-details"><summary>Neighboring leaf connections</summary>
      <dl className="wear-food-metrics">
        <div><dt>Clear / potential bridges</dt><dd>{frame.bridgeStats.clear.toLocaleString()} / {frame.bridgeStats.potential.toLocaleString()}</dd></div>
        <div><dt>Carrying tension now</dt><dd>{frame.bridgeStats.loaded.toLocaleString()}</dd></div>
        <div><dt>Unrepresented / torn</dt><dd>{(frame.bridgeStats.potential-frame.bridgeStats.clear).toLocaleString()} / {frame.bridgeStats.torn.toLocaleString()}</dd></div>
        <div><dt>Connections that slipped</dt><dd>{frame.bridgeStats.pulled.toLocaleString()}</dd></div>
        <div><dt>Largest pull-through</dt><dd>{frame.bridgeStats.maxPullThroughMm.toFixed(3)} mm</dd></div>
      </dl>
      <p className="wear-note">These counts cover all candidate connections. The view shows {frame.bridgeStats.displayed.toLocaleString()} sampled complete routes in this frame; clear means the path avoids tooth material.</p>
    </details>}
    <p className="wear-note">The next fresh bundle on the current teeth. Preview does not advance the bundle sequence. Colors follow sampled solver states. Wear is committed by Run bites or One bite.</p>
    {preview.foodLaw==="effective" ? <p className="wear-note">Dots show local load-bearing food support, not individual fragments. Their displayed area decreases as support releases; thickness follows local compression. The initial outlines locate the three food pieces. Released material is treated as outside the contact region without calculating its trajectory.</p> : <>
      {preview.transport?.mode === "retained" && <p className="wear-note">Tearing breaks tensile connections but retains the fragments. Fragment escape is not yet resolved. The amount shown is the initial, uncompressed material sampled inside the grid. Leaf pull-through still lacks a finite material-supply model.</p>}
      <p className="wear-note">Food routes between neighboring pinch sites follow the available spaces around teeth and can carry tension. Limited grip lets the leaf pull through; sufficient stretch tears it. If an intact route can no longer be represented without crossing teeth, the run stops at the last valid closing pose. This approximates connected leaves without resolving a folded sheet.</p>
    </>}
  </div>;
}

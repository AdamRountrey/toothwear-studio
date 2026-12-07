import { useEffect, useState } from "react";
import { Pause, Play } from "lucide-react";
import type { hingePreviewPose } from "./hingePreview";

interface Props {
  pose: NonNullable<ReturnType<typeof hingePreviewPose>>;
  fraction: number | null;
  onFraction: (fraction: number | null) => void;
  prepared: boolean;
  worn: boolean;
  lastPeak?: number;
  unit: string;
}

const playbackMs = 3000;
const rounded = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 2 });

export function HingeMotionControls({ pose, fraction, onFraction, prepared, worn, lastPeak, unit }: Props) {
  const [playFrom, setPlayFrom] = useState<number | null>(null);
  const reversalFraction = lastPeak !== undefined && lastPeak >= pose.startTravel && lastPeak <= pose.totalTravel
    ? (lastPeak - pose.startTravel) / (pose.totalTravel - pose.startTravel) : null;
  useEffect(() => {
    if (playFrom === null) return;
    let frame: number;
    const started = performance.now();
    function tick(now: number) {
      const next = Math.min(1, playFrom! + (now - started) / playbackMs);
      onFraction(next);
      if (next === 1) setPlayFrom(null);
      else frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playFrom, onFraction]);

  function scrub(next: number | null) {
    setPlayFrom(null);
    onFraction(next);
  }
  function togglePlayback() {
    if (playFrom !== null) { setPlayFrom(null); return; }
    const start = fraction === 1 ? 0 : fraction ?? 0;
    onFraction(start);
    setPlayFrom(start);
  }
  return (
    <div className="wear-motion-preview" role="group" aria-label="Hinge motion preview">
      <div className="wear-motion-title"><strong>Motion preview</strong>
        <button type="button" className="wear-secondary" onClick={togglePlayback}
          aria-label={playFrom === null ? "Play hinge motion preview" : "Pause hinge motion preview"}>
          {playFrom === null ? <Play size={13} /> : <Pause size={13} />}
          {playFrom !== null ? "Pause" : fraction === 1 ? "Replay" : "Play"}
        </button>
      </div>
      <input aria-label="Scrub hinge motion" aria-valuetext={`${rounded(pose.travel)} ${unit} of rear tooth travel`}
        type="range" min="0" max="1" step="0.001" value={fraction ?? 0} onChange={e => scrub(Number(e.target.value))} />
      <div className="wear-motion-extents"><span>{pose.startTravel !== 0 ? `Open · ${rounded(pose.startTravel)} ${unit}` : prepared ? "Prepared start" : "Setup pose"}</span><span>{rounded(pose.totalTravel)} {unit} rear arc</span></div>
      <p className="wear-note">{fraction !== null
        ? `${rounded(pose.travel)} ${unit} along the arc · ${rounded(pose.angleDegrees)}° from setup.${lastPeak !== undefined && pose.travel > lastPeak + 1e-8 ? " Past the last bite’s reversal." : ""}`
        : worn ? "Move the lower jaw to inspect the current wear facets." : prepared ? "Preview the closing stroke from the prepared opening." : "Preview from the setup pose. Prepare the grid to locate first direct contact."}</p>
      {(fraction !== null || pose.firstContactFraction !== null || reversalFraction !== null) && <div className="wear-motion-actions">
        {reversalFraction !== null && <button type="button" className="wear-text-button" onClick={() => scrub(reversalFraction)}>Last bite reversal · {rounded(lastPeak!)} {unit}</button>}
        {pose.firstContactFraction !== null && <button type="button" className="wear-text-button" onClick={() => scrub(pose.firstContactFraction)}>{worn ? "Original first contact" : "Preview first direct contact"}</button>}
        {fraction !== null && <button type="button" className="wear-text-button" onClick={() => scrub(null)}>Exit preview</button>}
      </div>}
    </div>
  );
}

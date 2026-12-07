import { useEffect, useState } from "react";
import { Pause, Play } from "lucide-react";

interface Props {
  progress: number;
  onProgress: (fraction: number) => void;
  peakClosure: number;
}

export function WaferMotionControls({ progress, onProgress, peakClosure }: Props) {
  const [playFrom, setPlayFrom] = useState<number | null>(null);
  const travel = peakClosure * (1 - Math.abs(2 * progress - 1));
  const phase = progress === 0 ? "Open" : progress === 1 ? "Reopened" : progress === 0.5 ? "Reversal" : progress < 0.5 ? "Closing" : "Opening";
  const position = `${phase} · ${travel.toFixed(2)} mm`;
  useEffect(() => {
    if (playFrom === null) return;
    let frame: number;
    const start = performance.now();
    const tick = (now: number) => {
      const next = Math.min(1, playFrom + (now - start) / 4500);
      onProgress(next);
      if (next === 1) setPlayFrom(null);
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playFrom, onProgress]);

  function scrub(fraction: number) {
    setPlayFrom(null);
    onProgress(fraction);
  }
  function play() {
    if (playFrom !== null) { setPlayFrom(null); return; }
    const start = progress === 1 ? 0 : progress;
    onProgress(start);
    setPlayFrom(start);
  }
  return <div className="wear-motion-preview" role="group" aria-label="Food wafer bite preview">
    <div className="wear-motion-title"><strong>Next bite · {position}</strong>
      <button type="button" className="wear-secondary" onClick={play} aria-label={playFrom === null ? "Play wafer bite" : "Pause wafer bite"}>
        {playFrom === null ? <Play size={13} /> : <Pause size={13} />}{playFrom === null ? "Play bite" : "Pause"}
      </button>
    </div>
    <input type="range" aria-label="Scrub wafer bite" aria-valuetext={position} min={0} max={1} step={0.001}
      value={progress} onChange={e => scrub(Number(e.target.value))} />
    <div className="wear-motion-actions">
      <button type="button" className="wear-text-button" onClick={() => scrub(0)}>Open</button>
      <button type="button" className="wear-text-button" onClick={() => scrub(0.5)}>At reversal · {peakClosure.toFixed(2)} mm</button>
      <button type="button" className="wear-text-button" onClick={() => scrub(1)}>Reopened</button>
    </div>
  </div>;
}

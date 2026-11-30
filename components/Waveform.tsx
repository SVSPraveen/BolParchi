'use client';

export interface WaveformProps {
  level: number;
  active: boolean;
}

export function Waveform({ level, active }: WaveformProps) {
  const clamped = Math.max(0, Math.min(1, level));
  const effectiveAmp = active ? Math.max(0.08, clamped) : 0.04;
  const midY = 32;
  const maxSwing = 26;

  const points: string[] = [];
  const steps = 28;
  for (let i = 0; i <= steps; i += 1) {
    const x = Math.round((i / steps) * 280);
    const envelope = Math.sin((i / steps) * Math.PI);
    const wave =
      Math.sin(i * 0.95 + clamped * 12) * 0.65 +
      Math.cos(i * 1.7 - clamped * 8) * 0.35;
    const y = Math.round(midY + wave * envelope * effectiveAmp * maxSwing);
    points.push(`${i === 0 ? 'M' : 'L'}${x} ${y}`);
  }

  return (
    <div className="w-full py-2" aria-hidden="true">
      <svg
        viewBox="0 0 280 64"
        className="h-16 w-full overflow-visible"
        preserveAspectRatio="none"
      >
        <line
          x1="0"
          y1={midY}
          x2="280"
          y2={midY}
          stroke="#9AA3B5"
          strokeWidth="1.5"
          strokeDasharray="4 4"
        />
        <path
          d={points.join(' ')}
          fill="none"
          stroke="#14329E"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

// Hand-written SVG weight chart [US-023] [FR-059] [NFR-002] [NFR-022] (plan D8): no chart library.
// `role="img"` with a text summary; the table next to it is the full data alternative.
import { type ReactElement } from 'react';
import '../../styles/pets.css';

export interface ChartPoint {
  /** YYYY-MM-DD */
  date: string;
  kg: number;
}

export interface WeightChartProps {
  /** Any order; sorted by date inside. */
  points: readonly ChartPoint[];
  /** Accessible name and summary of the whole chart. */
  label: string;
  xAxisLabel: string;
  yAxisLabel: string;
  formatDate: (date: string) => string;
  formatKg: (kg: number) => string;
}

const W = 640;
const H = 260;
const PAD = { top: 16, right: 24, bottom: 40, left: 56 };

const dayOf = (date: string): number => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

export function WeightChart({
  points,
  label,
  xAxisLabel,
  yAxisLabel,
  formatDate,
  formatKg,
}: WeightChartProps): ReactElement {
  const sorted = [...points].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const kgs = sorted.map((p) => p.kg);
  let lo = Math.min(...kgs);
  let hi = Math.max(...kgs);
  const span = hi - lo || 1;
  lo -= span * 0.1;
  hi += span * 0.1;
  if (lo < 0) lo = 0;
  const d0 = sorted.length > 0 ? dayOf(sorted[0]!.date) : 0;
  const d1 = sorted.length > 0 ? dayOf(sorted[sorted.length - 1]!.date) : 0;
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const x = (date: string): number =>
    PAD.left + (d1 === d0 ? plotW / 2 : ((dayOf(date) - d0) / (d1 - d0)) * plotW);
  const y = (kg: number): number => PAD.top + plotH - ((kg - lo) / (hi - lo)) * plotH;
  const yTicks = [lo, (lo + hi) / 2, hi];
  const first = sorted[0];
  const last = sorted[sorted.length - 1];

  return (
    // Reserved height from the aspect ratio: no layout shift while data loads or the range changes.
    <div className="weight-chart">
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height="100%"
        preserveAspectRatio="xMidYMid meet"
      >
        <g stroke="currentColor" strokeOpacity="0.35" fill="none">
          <line x1={PAD.left} y1={PAD.top} x2={PAD.left} y2={PAD.top + plotH} />
          <line x1={PAD.left} y1={PAD.top + plotH} x2={PAD.left + plotW} y2={PAD.top + plotH} />
          {yTicks.map((tick) => (
            <line
              key={tick}
              x1={PAD.left}
              y1={y(tick)}
              x2={PAD.left + plotW}
              y2={y(tick)}
              strokeDasharray="2 4"
            />
          ))}
        </g>
        <g fill="currentColor" fontSize="12">
          {yTicks.map((tick) => (
            <text key={tick} x={PAD.left - 8} y={y(tick) + 4} textAnchor="end">
              {formatKg(tick)}
            </text>
          ))}
          {first ? (
            <text
              x={x(first.date)}
              y={H - 18}
              textAnchor={last && last !== first ? 'start' : 'middle'}
            >
              {formatDate(first.date)}
            </text>
          ) : null}
          {last && last !== first ? (
            <text x={x(last.date)} y={H - 18} textAnchor="end">
              {formatDate(last.date)}
            </text>
          ) : null}
          <text x={PAD.left + plotW / 2} y={H - 2} textAnchor="middle" fontSize="11">
            {xAxisLabel}
          </text>
          <text
            transform={`translate(12 ${PAD.top + plotH / 2}) rotate(-90)`}
            textAnchor="middle"
            fontSize="11"
          >
            {yAxisLabel}
          </text>
        </g>
        {sorted.length > 1 ? (
          <polyline
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
            points={sorted.map((p) => `${x(p.date)},${y(p.kg)}`).join(' ')}
          />
        ) : null}
        {sorted.map((p) => (
          <circle
            key={p.date}
            data-point={p.date}
            cx={x(p.date)}
            cy={y(p.kg)}
            r="4"
            fill="currentColor"
          />
        ))}
      </svg>
    </div>
  );
}

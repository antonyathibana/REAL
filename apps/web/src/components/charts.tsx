'use client';

import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { formatCount, formatNumber } from '@/lib/format';
import { cn } from './ui';

/**
 * Small chart primitives for the admin dashboards.
 *
 * Conventions: one measure per chart (never two y-scales — different measures
 * get their own small chart), a single validated data colour (`--chart-1`),
 * thin bars with a rounded data-end and a square baseline, recessive axes,
 * text in text tokens rather than the series colour, a hover / keyboard
 * tooltip on every mark, and a table view of the same numbers.
 */

/** Round a maximum up to a clean axis value (1, 2, 5 × 10^n). */
function niceMax(max: number): number {
  if (max <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(max));
  const scaled = max / magnitude;
  return (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10) * magnitude;
}

export function StatTile({ label, value, hint, children }: { label: string; value: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-border bg-surface p-4">
      <p className="text-sm text-fg-muted">{label}</p>
      <p className="mt-1 text-2xl font-semibold leading-tight">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-fg-muted">{hint}</p>}
      {children}
    </div>
  );
}

export interface Point {
  /** Category shown on the axis and in the tooltip, e.g. a date. */
  label: string;
  value: number;
}

/**
 * Single-series column chart. The whole chart is one tab stop; arrow keys
 * move between columns, and the focused or hovered column shows its value.
 */
export function ColumnChart({
  title,
  data,
  unit,
  height = 132,
  summary = 'total',
}: {
  title: string;
  data: Point[];
  unit?: string;
  height?: number;
  /** Counts add up to a total; a daily rate (e.g. active users) is averaged. */
  summary?: 'total' | 'average';
}) {
  const [active, setActive] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const titleId = useId();
  const top = niceMax(Math.max(0, ...data.map((d) => d.value)));
  const total = data.reduce((sum, d) => sum + d.value, 0);
  const current = active !== null ? data[active] : undefined;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (data.length === 0) return;
    if (e.key === 'ArrowRight') setActive((i) => Math.min(data.length - 1, (i ?? -1) + 1));
    else if (e.key === 'ArrowLeft') setActive((i) => Math.max(0, (i ?? data.length) - 1));
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(data.length - 1);
    else if (e.key === 'Escape') setActive(null);
    else return;
    e.preventDefault();
  };

  return (
    <figure className="rounded-2xl border border-border bg-surface p-4">
      <figcaption className="flex items-start justify-between gap-3">
        <div>
          <h3 id={titleId} className="text-sm font-semibold">
            {title}
          </h3>
          {/* The readout doubles as the tooltip: value leads, label follows. */}
          <p className="text-sm text-fg-muted" aria-live="polite">
            {current ? (
              <>
                <strong className="text-fg">{formatNumber(current.value)}</strong>
                {unit ? ` ${unit}` : ''} · {current.label}
              </>
            ) : (
              <>
                <strong className="text-fg">{formatNumber(summary === 'average' ? Math.round(total / Math.max(1, data.length)) : total)}</strong>{' '}
                {summary === 'average' ? 'per day on average' : 'in this period'}
              </>
            )}
          </p>
        </div>
        <button type="button" onClick={() => setShowTable((v) => !v)} aria-pressed={showTable} className="rounded-full px-2 py-1 text-xs font-semibold text-fg-muted hover:bg-muted hover:text-fg">
          {showTable ? 'Chart' : 'Table'}
        </button>
      </figcaption>

      {showTable ? (
        <div className="mt-3 max-h-48 overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-fg-muted">
              <tr>
                <th scope="col" className="py-1 font-medium">
                  Date
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  {title}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.label} className="border-t border-border">
                  <td className="py-1">{d.label}</td>
                  <td className="py-1 text-right tabular-nums">{formatNumber(d.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="mt-3 flex gap-2">
          {/* y axis: just the top and the baseline, as clean round numbers */}
          <div className="flex flex-col justify-between pb-5 text-right text-[11px] tabular-nums text-fg-muted" style={{ height }} aria-hidden>
            <span>{formatCount(top)}</span>
            <span>0</span>
          </div>
          <div className="min-w-0 flex-1">
            <div
              role="group"
              tabIndex={0}
              aria-labelledby={titleId}
              aria-describedby={`${titleId}-hint`}
              onKeyDown={onKeyDown}
              onBlur={() => setActive(null)}
              onPointerLeave={() => setActive(null)}
              className="relative flex items-end gap-[2px] rounded-sm border-b border-border bg-[linear-gradient(to_bottom,var(--border)_1px,transparent_1px)] bg-[length:100%_100%] bg-no-repeat"
              style={{ height: height - 20 }}
            >
              {data.map((d, index) => (
                // The hit target is the full-height slot, not just the painted bar.
                <div key={d.label} onPointerEnter={() => setActive(index)} className="flex h-full min-w-0 flex-1 items-end justify-center">
                  <div
                    className={cn('w-full max-w-6 rounded-t-[4px] bg-chart transition-opacity', active !== null && active !== index && 'opacity-45')}
                    style={{ height: `${top > 0 ? Math.max(d.value > 0 ? 2 : 0, (d.value / top) * 100) : 0}%` }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-1 flex justify-between text-[11px] text-fg-muted" aria-hidden>
              <span>{data[0]?.label}</span>
              <span>{data[data.length - 1]?.label}</span>
            </div>
            <span id={`${titleId}-hint`} className="sr-only">
              Column chart. Use the left and right arrow keys to read each value, or switch to the table view.
            </span>
          </div>
        </div>
      )}
    </figure>
  );
}

/** Ranked horizontal bars for comparing magnitudes across categories. */
export function BarList({ title, items, format = formatNumber, empty }: { title: string; items: Point[]; format?: (n: number) => string; empty: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <figure className="rounded-2xl border border-border bg-surface p-4">
      <figcaption className="text-sm font-semibold">{title}</figcaption>
      {items.length === 0 ? (
        <p className="mt-3 text-sm text-fg-muted">{empty}</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {items.map((item) => (
            <li key={item.label} className="group grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-sm">
              <span className="truncate text-fg-muted group-hover:text-fg" title={item.label}>
                {item.label}
              </span>
              <span className="h-3">
                <span className="block h-full rounded-r-[4px] bg-chart transition-opacity group-hover:opacity-80" style={{ width: `${Math.max(1, (item.value / max) * 100)}%` }} />
              </span>
              {/* Value at the bar's tip, in a text token rather than the data colour. */}
              <span className="tabular-nums font-medium">{format(item.value)}</span>
            </li>
          ))}
        </ul>
      )}
    </figure>
  );
}

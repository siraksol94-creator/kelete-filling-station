// UX-3 — this week's takings as stacked bars: fuel and shop (plain SVG, no
// chart library). Each bar has a tooltip; a text summary is read out to
// screen readers.
import React, { useEffect, useState } from 'react';
import { trendBars, niceMax } from './stationMetrics';

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dayName = (ymd) => { const [y, m, d] = String(ymd).split('-').map(Number); return DAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] || ymd; };
// Axis labels stay short so they fit on a phone: 50,000 → 50k; 1,200,000 → 1.2m.
const axis = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}m` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : Math.round(n).toLocaleString('en-ZM'));
const k = (n) => `${(Number(n || 0) < 0 ? '−' : '')}K${Math.round(Math.abs(Number(n || 0))).toLocaleString('en-ZM')}`;

// On a phone the chart is drawn narrower (not just scaled down), so its
// labels stay readable.
function useNarrow() {
  const [q] = useState(() => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 640px)') : null));
  const [narrow, setNarrow] = useState(!!(q && q.matches));
  useEffect(() => {
    if (!q) return undefined;
    const f = (e) => setNarrow(e.matches);
    if (q.addEventListener) q.addEventListener('change', f); else q.addListener(f);
    return () => { if (q.removeEventListener) q.removeEventListener('change', f); else q.removeListener(f); };
  }, [q]);
  return narrow;
}

// otherLabel: what the non-fuel part is called ('Lubricants & other' at a fuel station).
// noFuel: a shop — one colour, no Fuel in the legend (2026-12-09).
// firstLabel: what the blue part is ('Fuel'; 'Fuel stations' for HQ's group chart).
// Short K formatting for on-bar labels: K8,250 → K8.2k, K1,284,500 → K1.3m.
const compactK = (n) => { const v = Math.abs(Number(n || 0)); const s = Number(n || 0) < 0 ? '−' : ''; return v >= 1e6 ? `${s}K${(v / 1e6).toFixed(1)}m` : v >= 1e4 ? `${s}K${(v / 1e3).toFixed(1)}k` : v >= 1e3 ? `${s}K${Math.round(v).toLocaleString('en-ZM')}` : `${s}K${Math.round(v)}`; };

export default function TrendBars({ rows, height = 190, today, otherLabel = 'Shop', noFuel = false, firstLabel = 'Fuel', part }) {
  const narrow = useNarrow();
  const [hover, setHover] = useState(-1);
  const all = trendBars(rows);
  const bars = part ? all.map((b) => ({ ...b, total: b[part], fuel: part === 'fuel' ? b.fuel : 0, shop: part === 'shop' ? b.shop : 0 })) : all;
  if (!bars.length) return <div className="k-muted" style={{ padding: 24, textAlign: 'center' }}>No sales this week yet.</div>;
  const max = niceMax(bars.map((b) => b.total), 100);
  const W = narrow ? 340 : 560, H = narrow ? 220 : height, padL = narrow ? 44 : 52, padB = 26, padT = 24;
  const plotH = H - padB - padT, slot = (W - padL) / bars.length, bw = Math.min(46, slot * 0.6);
  const y = (v) => padT + plotH - (v / max) * plotH;
  const summary = bars.map((b) => `${dayName(b.date)} ${k(b.total)} (${firstLabel.toLowerCase()} ${k(b.fuel)}, ${otherLabel.toLowerCase()} ${k(b.shop)})`).join('; ');
  const hb = hover >= 0 && hover < bars.length ? bars[hover] : null;
  const hx = hb ? padL + hover * slot + slot / 2 : 0;
  const hy = hb ? y(hb.total) : 0;
  return (
    <figure className="k-trend" aria-label={`Takings this week: ${summary}`} role="img">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false" style={{ maxWidth: 720, display: 'block', margin: '0 auto' }}>
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line x1={padL} x2={W} y1={y(max * t)} y2={y(max * t)} stroke="#e2e8f0" />
            <text x={padL - 8} y={y(max * t) + 4} fontSize="11" textAnchor="end" fill="#475569">{t === 0 ? '0' : axis(max * t)}</text>
          </g>
        ))}
        {bars.map((b, i) => {
          const x = padL + i * slot + (slot - bw) / 2;
          const isToday = b.date === today;
          const hitW = slot * 0.9;
          const hitX = padL + i * slot + (slot - hitW) / 2;
          return (
            <g key={b.date} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover((h) => (h === i ? -1 : h))}>
              <title>{noFuel ? `${dayName(b.date)} ${b.date}: ${k(b.total)}` : `${dayName(b.date)} ${b.date}: ${k(b.total)} — ${firstLabel.toLowerCase()} ${k(b.fuel)}, ${otherLabel.toLowerCase()} ${k(b.shop)}`}</title>
              <rect x={x} y={y(b.total)} width={bw} height={Math.max(0, y(b.fuel) - y(b.total))} rx="3" fill="#6d28d9" />
              <rect x={x} y={y(b.fuel)} width={bw} height={Math.max(0, y(0) - y(b.fuel))} rx="3" fill="#0e7490" />
              <rect x={x + bw * 0.12} y={y(b.total)} width={bw * 0.18} height={Math.max(0, y(0) - y(b.total))} fill="#fff" opacity=".18" />
              {b.total > 0 && (
                <text x={x + bw / 2} y={Math.max(padT - 4, y(b.total) - 6)} fontSize={narrow ? 10 : 11} textAnchor="middle" fill="#0f172a" fontWeight={700}>{compactK(b.total)}</text>
              )}
              <text x={x + bw / 2} y={H - 8} fontSize={narrow ? 10.5 : 11.5} textAnchor="middle" fill={isToday ? '#0f172a' : '#475569'} fontWeight={isToday ? 800 : 500}>{isToday ? 'Today' : dayName(b.date)}</text>
              <rect x={hitX} y={padT} width={hitW} height={plotH} fill="transparent" style={{ cursor: 'pointer' }} />
            </g>
          );
        })}
        {hb && (() => {
          const lines = noFuel
            ? [`${dayName(hb.date)} ${hb.date}`, k(hb.total)]
            : [`${dayName(hb.date)} ${hb.date}`, `Total ${k(hb.total)}`, `${firstLabel} ${k(hb.fuel)}`, `${otherLabel} ${k(hb.shop)}`];
          const lw = Math.max(...lines.map((l) => l.length)) * 6.6 + 16;
          const lh = 15, bh = lines.length * lh + 10;
          let bx = hx - lw / 2;
          if (bx < padL) bx = padL;
          if (bx + lw > W) bx = W - lw;
          let by = hy - bh - 8;
          if (by < padT) by = hy + 8;
          return (
            <g pointerEvents="none">
              <rect x={bx} y={by} width={lw} height={bh} rx="6" fill="#0f172a" opacity=".92" />
              {lines.map((t, i) => (
                <text key={i} x={bx + lw / 2} y={by + 14 + i * lh} textAnchor="middle" fontSize="11.5" fontWeight={i === 0 ? 700 : 500} fill="#fff">{t}</text>
              ))}
            </g>
          );
        })()}
      </svg>
      <figcaption className="k-trend-legend">
        {!noFuel && <span><i style={{ background: '#0e7490' }} aria-hidden="true" />{firstLabel}</span>}
        <span><i style={{ background: '#6d28d9' }} aria-hidden="true" />{otherLabel}</span>
      </figcaption>
    </figure>
  );
}

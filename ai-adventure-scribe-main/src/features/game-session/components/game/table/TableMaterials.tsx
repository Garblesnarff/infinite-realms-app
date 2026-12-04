import React from 'react';

import '@/styles/ir-table-screen.css';

/**
 * The Table materials from the Explore board (docs/design/canvas/Explore.dc.html): SVG filters
 * for wood grain, paper grain, stains and torn (deckle) edges, the candle and the coin.
 * Mount <TableDefs /> once per screen; the ids are prefixed `ir-` so they cannot clash.
 * Filters go only on empty backing layers, never on text or on a scroll container.
 */
export const TableDefs: React.FC = () => (
  <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
    <defs>
      <filter id="ir-woodgrain" x="0" y="0" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.0022 0.085" numOctaves="4" seed="7" />
        <feColorMatrix
          type="matrix"
          values="0 0 0 0 0.10  0 0 0 0 0.055  0 0 0 0 0.025  1.35 0 0 0 -0.42"
        />
      </filter>
      <filter id="ir-noise" x="0" y="0" width="100%" height="100%">
        <feTurbulence
          type="fractalNoise"
          baseFrequency="0.85"
          numOctaves="3"
          stitchTiles="stitch"
        />
        <feColorMatrix type="saturate" values="0" />
      </filter>
      <filter id="ir-stain" x="0" y="0" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.018" numOctaves="5" seed="4" />
        <feColorMatrix
          type="matrix"
          values="0 0 0 0 0.42  0 0 0 0 0.27  0 0 0 0 0.10  0.95 0 0 0 -0.43"
        />
      </filter>
      <filter id="ir-deckle" x="-3%" y="-3%" width="106%" height="106%">
        <feTurbulence
          type="fractalNoise"
          baseFrequency="0.045"
          numOctaves="3"
          seed="11"
          result="t"
        />
        <feDisplacementMap
          in="SourceGraphic"
          in2="t"
          scale="9"
          xChannelSelector="R"
          yChannelSelector="G"
        />
      </filter>
      <linearGradient id="ir-c-wax" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#a28a62" />
        <stop offset=".22" stopColor="#e6d8b6" />
        <stop offset=".45" stopColor="#fff7e3" />
        <stop offset=".64" stopColor="#efe1c0" />
        <stop offset="1" stopColor="#937d56" />
      </linearGradient>
      <linearGradient id="ir-c-wax-lit" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#ffbe5a" stopOpacity=".55" />
        <stop offset=".45" stopColor="#ffbe5a" stopOpacity="0" />
      </linearGradient>
      <radialGradient id="ir-c-pool" cx=".5" cy=".5" r=".5">
        <stop offset="0" stopColor="#fff2cf" />
        <stop offset=".7" stopColor="#f3dfae" />
        <stop offset="1" stopColor="#cdb487" />
      </radialGradient>
      <linearGradient id="ir-c-brass" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#4a3418" />
        <stop offset=".28" stopColor="#b08a45" />
        <stop offset=".47" stopColor="#f6e3b8" />
        <stop offset=".62" stopColor="#c9a25e" />
        <stop offset="1" stopColor="#3f2c14" />
      </linearGradient>
      <radialGradient id="ir-c-dish" cx=".42" cy=".3" r=".75">
        <stop offset="0" stopColor="#f6e3b8" />
        <stop offset=".5" stopColor="#b08a45" />
        <stop offset="1" stopColor="#3f2c14" />
      </radialGradient>
      <radialGradient id="ir-c-halo" cx=".5" cy=".5" r=".5">
        <stop offset="0" stopColor="#ffd68c" stopOpacity=".8" />
        <stop offset=".35" stopColor="#ffaa50" stopOpacity=".3" />
        <stop offset="1" stopColor="#ff8c32" stopOpacity="0" />
      </radialGradient>
      <radialGradient id="ir-c-flame" cx=".5" cy=".8" r=".78">
        <stop offset="0" stopColor="#fffdf2" />
        <stop offset=".25" stopColor="#fff0b8" />
        <stop offset=".55" stopColor="#ffc05a" />
        <stop offset=".85" stopColor="#ff7a1f" stopOpacity=".7" />
        <stop offset="1" stopColor="#ff5a0a" stopOpacity="0" />
      </radialGradient>
      <radialGradient id="ir-c-core" cx=".5" cy=".72" r=".6">
        <stop offset="0" stopColor="#ffffff" />
        <stop offset=".6" stopColor="#fff6d8" stopOpacity=".9" />
        <stop offset="1" stopColor="#fff0b8" stopOpacity="0" />
      </radialGradient>
      <radialGradient id="ir-c-blue" cx=".5" cy=".5" r=".5">
        <stop offset="0" stopColor="#6c8cff" stopOpacity=".9" />
        <stop offset="1" stopColor="#3a5bff" stopOpacity="0" />
      </radialGradient>
      <filter id="ir-c-soft" x="-60%" y="-60%" width="220%" height="220%">
        <feGaussianBlur stdDeviation="1.1" />
      </filter>
      <filter id="ir-c-blur" x="-60%" y="-60%" width="220%" height="220%">
        <feGaussianBlur stdDeviation="3" />
      </filter>
      <linearGradient id="ir-clip-metal" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#6f747d" />
        <stop offset=".3" stopColor="#eef1f5" />
        <stop offset=".52" stopColor="#aeb3bc" />
        <stop offset=".78" stopColor="#f7f9fb" />
        <stop offset="1" stopColor="#7e838c" />
      </linearGradient>
      <radialGradient id="ir-coin" cx=".38" cy=".32" r=".8">
        <stop offset="0" stopColor="#fff3cf" />
        <stop offset=".35" stopColor="#e2c07a" />
        <stop offset=".75" stopColor="#a9823f" />
        <stop offset="1" stopColor="#5a4020" />
      </radialGradient>
    </defs>
  </svg>
);

/** A full-size SVG rect painted with one of the filters above. */
const FilterFill: React.FC<{ filter: string; className?: string }> = ({ filter, className }) => (
  <svg
    className={`pointer-events-none absolute inset-0 h-full w-full ${className ?? ''}`}
    preserveAspectRatio="none"
    aria-hidden="true"
    focusable="false"
  >
    <rect width="100%" height="100%" filter={`url(#${filter})`} />
  </svg>
);

/** Walnut table, vignette and candle glow behind the whole screen. */
export const TableBackdrop: React.FC = () => (
  <div
    className="ir-ts-backdrop pointer-events-none absolute inset-0 overflow-hidden"
    aria-hidden="true"
  >
    <FilterFill filter="ir-woodgrain" />
    <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_55%,transparent_40%,rgba(0,0,0,0.55)_100%)]" />
    <div className="ir-ts-flicker absolute -left-64 -top-80 h-[700px] w-[700px] rounded-full bg-[radial-gradient(circle,rgba(255,186,96,0.32)_0%,rgba(255,160,70,0.13)_35%,transparent_68%)]" />
    <TableCandle />
    <span className="ir-ts-mote" style={{ left: 160, top: 300, animationDuration: '11s' }} />
    <span
      className="ir-ts-mote"
      style={{ left: 240, top: 420, animationDuration: '14s', animationDelay: '3s' }}
    />
    <span
      className="ir-ts-mote"
      style={{ left: 330, top: 260, animationDuration: '16s', animationDelay: '1.5s' }}
    />
  </div>
);

/** The brass candlestick from the board, top left of the table. */
export const TableCandle: React.FC = () => (
  <svg
    className="ir-ts-candle absolute overflow-visible"
    viewBox="0 0 100 172"
    aria-hidden="true"
    focusable="false"
  >
    <ellipse cx="58" cy="161" rx="48" ry="8" fill="rgba(0,0,0,.55)" filter="url(#ir-c-blur)" />
    <path
      d="M86 150 c13 -1 16 -17 4 -20 c-7 -1.5 -10 3 -8 7.5"
      fill="none"
      stroke="url(#ir-c-brass)"
      strokeWidth="3.4"
      strokeLinecap="round"
    />
    <ellipse cx="50" cy="152" rx="42" ry="10" fill="url(#ir-c-dish)" />
    <ellipse cx="50" cy="149" rx="38" ry="7.4" fill="#5a4020" />
    <ellipse cx="50" cy="148.4" rx="36" ry="6.4" fill="url(#ir-c-brass)" opacity=".92" />
    <path d="M34 146 L36.5 131 H63.5 L66 146 Z" fill="url(#ir-c-brass)" />
    <ellipse cx="50" cy="131.2" rx="13.6" ry="3" fill="#7a5a28" />
    <path d="M37 132 V64 Q37 60 41 60 H59 Q63 60 63 64 V132 Z" fill="url(#ir-c-wax)" />
    <path d="M37 64 V132 H63 V64 Z" fill="url(#ir-c-wax-lit)" />
    <path
      d="M40.8 61 C 40 70 42 78 40.4 86 C 39.8 90.4 43.8 90.8 43.5 86 C 43 78 45.2 70 44.6 62 Z"
      fill="#f6ecd4"
    />
    <path
      d="M56.2 61 C 57.2 66 55.6 71 57 76 C 57.6 79.2 60.4 78.8 59.8 75.2 C 59 70 60.6 66 59.6 61 Z"
      fill="#efe3c6"
    />
    <ellipse cx="50" cy="61" rx="13" ry="3.4" fill="#f7eed8" />
    <ellipse cx="50" cy="61.3" rx="10" ry="2.3" fill="url(#ir-c-pool)" />
    <path
      d="M50 61 C 50 57 49.4 54 50.6 50"
      stroke="#1a1008"
      strokeWidth="1.6"
      fill="none"
      strokeLinecap="round"
    />
    <circle cx="50.7" cy="50" r="1.3" fill="#ff8a2a" />
    <g className="ir-ts-halo">
      <circle cx="50" cy="38" r="36" fill="url(#ir-c-halo)" />
    </g>
    <g className="ir-ts-flame">
      <path
        d="M50 54.5 C 39.5 46 40.5 31 50 9 C 59.5 31 60.5 46 50 54.5 Z"
        fill="url(#ir-c-flame)"
        filter="url(#ir-c-soft)"
      />
      <g className="ir-ts-core">
        <path
          d="M50 52.5 C 44.6 47 45 38 50 25.5 C 55 38 55.4 47 50 52.5 Z"
          fill="url(#ir-c-core)"
        />
      </g>
      <ellipse cx="50" cy="50.6" rx="4.2" ry="3.2" fill="url(#ir-c-blue)" />
    </g>
  </svg>
);

/** The navy felt of the DM screen: radial navy, paper grain, a dashed stitch inside the edge. */
export const TableFelt: React.FC<{ className?: string }> = ({ className }) => (
  <div className={`ir-ts-felt pointer-events-none absolute ${className ?? ''}`} aria-hidden="true">
    <FilterFill filter="ir-noise" className="rounded-[24px] opacity-[0.22] mix-blend-overlay" />
    <div className="absolute inset-3 rounded-2xl border-[1.5px] border-dashed border-[rgba(213,176,112,0.28)]" />
  </div>
);

type ParchmentTone = 'page' | 'card' | 'map';

/**
 * The backing of a parchment sheet: torn edges, stains and a warm inner shadow. It is an empty
 * absolute layer; put it first inside a `relative` box and the content after it.
 */
export const ParchmentBacking: React.FC<{ tone?: ParchmentTone }> = ({ tone = 'card' }) => (
  <>
    <div
      className={`ir-ts-paper ir-ts-paper--${tone} pointer-events-none absolute inset-0`}
      aria-hidden="true"
    />
    <FilterFill
      filter="ir-stain"
      className={`mix-blend-multiply ${tone === 'page' ? 'opacity-90' : tone === 'map' ? 'opacity-70' : ''}`}
    />
    {tone === 'page' && (
      <div
        className="pointer-events-none absolute inset-0 rounded shadow-[inset_0_0_50px_rgba(120,80,30,0.35)]"
        aria-hidden="true"
      />
    )}
  </>
);

/** The Inspiration coin face (board: 64 px, gold with a star). */
export const CoinFace: React.FC<{ size?: number }> = ({ size = 64 }) => (
  <svg width={size} height={size} viewBox="0 0 72 72" aria-hidden="true" focusable="false">
    <ellipse cx="38" cy="42" rx="30" ry="27" fill="rgba(0,0,0,.45)" filter="url(#ir-c-soft)" />
    <circle cx="36" cy="36" r="31" fill="#5a4020" />
    <circle cx="36" cy="35" r="30" fill="url(#ir-coin)" stroke="#6e5226" strokeWidth="1.2" />
    <circle
      cx="36"
      cy="35"
      r="24"
      fill="none"
      stroke="#6e5226"
      strokeOpacity=".6"
      strokeWidth="1.2"
      strokeDasharray="2 2.4"
    />
    <polygon
      points="36,21 39.4,30.2 49.4,30.6 41.5,36.9 44.2,46.5 36,40.9 27.8,46.5 30.5,36.9 22.6,30.6 32.6,30.2"
      fill="#6e5226"
      stroke="#fff3cf"
      strokeOpacity=".55"
      strokeWidth=".8"
    />
  </svg>
);

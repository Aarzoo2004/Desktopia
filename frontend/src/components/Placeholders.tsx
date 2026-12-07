import { useState } from 'react'
import type { HouseVariant } from '../utils/villageGenerator'

export type PropArt = 'fountain' | 'flowers' | 'bench'
type AssetKind = HouseVariant | 'tree' | 'grass' | 'road' | 'mascot' | PropArt

const ROOF: Record<HouseVariant, string> = {
  cottage: '#c9694a', library: '#5b7fa6', studio: '#9a6bb5', workshop: '#6f8f4e', manor: '#8c3b3b',
}
const WALL: Record<HouseVariant, string> = {
  cottage: '#f6e3c3', library: '#efe6d2', studio: '#fbe0e8', workshop: '#e6d3b0', manor: '#f1e8dc',
}

/** SVG stand-ins that share the real sprites' bounding boxes (square houses/trees, 2912x1440 tiles). */
export function Placeholder({ kind, className, style }: { kind: AssetKind; className?: string; style?: React.CSSProperties }) {
  if (kind === 'grass' || kind === 'road') {
    const fill = kind === 'grass' ? '#9fd36b' : '#c9b99b'
    const stroke = kind === 'grass' ? '#7fb552' : '#a89878'
    return (
      <svg viewBox="0 0 2912 1440" className={className} style={style} aria-hidden>
        <polygon points="1457,76 2365,530 1457,984 549,530" fill={fill} stroke={stroke} strokeWidth="8" />
        <polygon points="549,530 1457,984 1457,1366 549,912" fill={kind === 'grass' ? '#8a6a45' : '#8b7b5e'} />
        <polygon points="2365,530 1457,984 1457,1366 2365,912" fill={kind === 'grass' ? '#765a3a' : '#776a50'} />
      </svg>
    )
  }
  if (kind === 'fountain') {
    return (
      <svg viewBox="0 0 200 200" className={className} style={style} aria-hidden>
        <ellipse cx="100" cy="150" rx="82" ry="34" fill="#cfc6b4" stroke="#a89f8c" strokeWidth="3" />
        <ellipse cx="100" cy="144" rx="68" ry="27" fill="#7fc8e8" />
        <rect x="90" y="84" width="20" height="62" rx="6" fill="#d9d0bd" />
        <ellipse cx="100" cy="86" rx="30" ry="11" fill="#d9d0bd" stroke="#a89f8c" strokeWidth="2" />
        <ellipse cx="100" cy="84" rx="22" ry="7" fill="#9bd7ef" />
        <path d="M100 84 q-4 -26 0 -34 q4 8 0 34" fill="#bfe8f6" />
      </svg>
    )
  }
  if (kind === 'flowers') {
    return (
      <svg viewBox="0 0 200 200" className={className} style={style} aria-hidden>
        <polygon points="100,110 170,145 100,180 30,145" fill="#8a5a33" stroke="#6b4423" strokeWidth="3" />
        <polygon points="100,116 158,145 100,172 42,145" fill="#6b4a2a" />
        {[[70,140,'#ff7aa8'],[100,150,'#ffd54a'],[130,140,'#b57cf0'],[100,132,'#ff9a5a'],[84,152,'#ffd54a'],[118,154,'#ff7aa8']].map(([x,y,c],i)=>(
          <g key={i}><circle cx={x as number} cy={(y as number)-6} r="8" fill={c as string} /><circle cx={x as number} cy={(y as number)-6} r="3" fill="#fff6c8" /></g>
        ))}
      </svg>
    )
  }
  if (kind === 'bench') {
    return (
      <svg viewBox="0 0 200 200" className={className} style={style} aria-hidden>
        <polygon points="40,120 120,90 168,112 88,144" fill="#b98652" stroke="#6b4423" strokeWidth="3" />
        <polygon points="40,120 88,144 88,156 40,132" fill="#96673a" />
        <polygon points="88,144 168,112 168,124 88,156" fill="#7d5430" />
        <polygon points="40,120 120,90 120,60 40,90" fill="#a8763f" stroke="#6b4423" strokeWidth="3" />
      </svg>
    )
  }
  if (kind === 'tree') {
    return (
      <svg viewBox="0 0 2048 2048" className={className} style={style} aria-hidden>
        <rect x="940" y="1250" width="170" height="560" rx="40" fill="#8a5a33" />
        <circle cx="1024" cy="800" r="560" fill="#4f9d4a" />
        <circle cx="760" cy="980" r="360" fill="#5fb258" />
        <circle cx="1300" cy="960" r="380" fill="#5fb258" />
      </svg>
    )
  }
  if (kind === 'mascot') return <svg viewBox="0 0 2048 2048" className={className} style={style} aria-hidden><ellipse cx="1024" cy="1100" rx="420" ry="560" fill="#8a4fc7" /></svg>
  const roof = ROOF[kind], wall = WALL[kind]
  const big = kind === 'manor'
  return (
    <svg viewBox="0 0 2048 2048" className={className} style={style} aria-hidden>
      <polygon points="1024,1300 1836,1550 1024,1805 213,1550" fill="#b9d98f" opacity="0.8" />
      <polygon points="400,1000 1024,1250 1024,1700 400,1450" fill={wall} stroke="#a88b63" strokeWidth="10" />
      <polygon points="1024,1250 1650,1000 1650,1450 1024,1700" fill="#ead3ab" stroke="#a88b63" strokeWidth="10" />
      <polygon points={big ? '300,1050 1024,200 1750,1050 1024,1300' : '330,1020 1024,420 1720,1020 1024,1280'} fill={roof} stroke="#00000030" strokeWidth="10" />
      <rect x="860" y="1400" width="150" height="250" rx="30" fill="#7a4e2b" transform="skewY(14)" />
      <rect x="1130" y="1310" width="200" height="170" rx="20" fill="#cfe9f5" stroke="#7a4e2b" strokeWidth="14" transform="skewY(-20) translate(0 650)" />
    </svg>
  )
}

/** Renders a PNG from /assets, switching to an SVG placeholder when it is missing. */
export function AssetImage({ file, kind, className, style, alt = '' }: {
  file: string; kind: AssetKind; className?: string; style?: React.CSSProperties; alt?: string
}) {
  const [failed, setFailed] = useState(false)
  if (failed) return <Placeholder kind={kind} className={className} style={style} />
  return (
    <img
      src={`/assets/web/${file}`}
      alt={alt}
      draggable={false}
      loading="eager"
      decoding="async"
      onError={() => setFailed(true)}
      className={className}
      style={style}
    />
  )
}

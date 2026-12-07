import { useState } from 'react'
import { motion, useReducedMotion, type MotionValue } from 'motion/react'

export type MascotMood = 'idle' | 'thinking' | 'speaking' | 'happy' | 'oops'

export const MASCOT_W = 118 // rendered sprite box (square)
export const MASCOT_BASE = 0.855 // visible bottom of mascot.png inside its square source (alpha bbox)

const SPRING = { type: 'spring', stiffness: 320, damping: 22 } as const

interface Props {
  /** world-space anchor (bottom-center of the mascot) */
  x: MotionValue<number>
  y: MotionValue<number>
  zIndex: MotionValue<number>
  /** 1 faces one way, -1 the other; updated as it walks */
  facing: MotionValue<number>
  walking: boolean
  mood: MascotMood
}

/** The AI guide. Uses /assets/web/mascot.png, or an animated SVG when the image is unavailable. */
export function MascotGuide({ x, y, zIndex, facing, walking, mood }: Props) {
  const reduce = useReducedMotion()
  const [imgFailed, setImgFailed] = useState(false)

  // Hop while walking, gentle breathing at rest, wobble while thinking, a little jump when happy.
  const body = reduce
    ? {}
    : walking
      ? { y: [0, -10, 0], rotate: [-3, 3, -3] }
      : mood === 'thinking'
        ? { y: 0, rotate: [-5, 5, -5] }
        : mood === 'happy'
          ? { y: [0, -14, 0], rotate: 0 }
          : { y: [0, -3, 0], rotate: 0 }
  const bodyTransition = reduce
    ? { duration: 0 }
    : walking
      ? { duration: 0.36, repeat: Infinity, ease: 'easeInOut' as const }
      : mood === 'thinking'
        ? { duration: 0.9, repeat: Infinity, ease: 'easeInOut' as const }
        : mood === 'happy'
          ? { ...SPRING, repeat: 2, repeatType: 'reverse' as const }
          : { duration: 2.6, repeat: Infinity, ease: 'easeInOut' as const }

  return (
    <motion.div
      className="pointer-events-none absolute left-0 top-0"
      style={{ x, y, zIndex, width: 0, height: 0 }}
      aria-hidden
    >
      <div className="absolute rounded-full" style={{ left: -26, top: -8, width: 52, height: 14, background: 'rgba(40,60,20,0.28)', filter: 'blur(3px)' }} />
      <motion.div
        className="absolute"
        style={{ left: -MASCOT_W / 2, top: -MASCOT_W * MASCOT_BASE, width: MASCOT_W, height: MASCOT_W, transformOrigin: '50% 92%' }}
        animate={body}
        transition={bodyTransition}
      >
        <motion.div className="h-full w-full" style={{ scaleX: facing }}>
          {imgFailed ? (
            <MascotFallbackSvg mood={mood} walking={walking} />
          ) : (
            <img
              src="/assets/web/mascot.png"
              alt=""
              draggable={false}
              onError={() => setImgFailed(true)}
              className="block h-full w-full select-none"
              style={{ maxWidth: 'none', filter: 'drop-shadow(0 4px 4px rgba(40,30,60,0.35))' }}
            />
          )}
        </motion.div>
        {mood === 'thinking' && (
          <div className="absolute left-1/2 top-[6%] flex -translate-x-1/2 gap-1">
            {[0, 1, 2].map(i => (
              <motion.span
                key={i} className="h-2 w-2 rounded-full bg-[#fff3b0]"
                style={{ boxShadow: '0 0 6px #ffcf4a' }}
                animate={reduce ? undefined : { y: [0, -6, 0], opacity: [0.5, 1, 0.5] }}
                transition={{ duration: 0.8, repeat: Infinity, delay: i * 0.15 }}
              />
            ))}
          </div>
        )}
      </motion.div>
    </motion.div>
  )
}

/** Expressive stand-in: eyes, brows and mouth change with the mood. */
function MascotFallbackSvg({ mood, walking }: { mood: MascotMood; walking: boolean }) {
  const reduce = useReducedMotion()
  const happy = mood === 'happy'
  const thinking = mood === 'thinking'
  const speaking = mood === 'speaking'
  const oops = mood === 'oops'
  return (
    <svg viewBox="0 0 200 200" className="h-full w-full" style={{ filter: 'drop-shadow(0 4px 4px rgba(40,30,60,0.35))' }}>
      {/* feet */}
      <motion.ellipse cx="78" cy="170" rx="16" ry="9" fill="#5b2d8c" animate={walking && !reduce ? { cy: [170, 164, 170] } : undefined} transition={{ duration: 0.36, repeat: Infinity }} />
      <motion.ellipse cx="122" cy="170" rx="16" ry="9" fill="#5b2d8c" animate={walking && !reduce ? { cy: [164, 170, 164] } : undefined} transition={{ duration: 0.36, repeat: Infinity }} />
      {/* body */}
      <ellipse cx="100" cy="112" rx="56" ry="62" fill="#8a4fc7" />
      <ellipse cx="100" cy="128" rx="38" ry="40" fill="#a87ad9" opacity="0.55" />
      {/* tuft */}
      <path d="M92 52 q8 -24 22 -10 q-12 2 -14 14z" fill="#ffd54a" />
      {/* arms */}
      <ellipse cx="44" cy="118" rx="12" ry="20" fill="#7a42b5" transform={`rotate(${happy ? -40 : 18} 44 118)`} />
      <ellipse cx="156" cy="118" rx="12" ry="20" fill="#7a42b5" transform={`rotate(${happy ? 40 : -18} 156 118)`} />
      {/* glasses */}
      <circle cx="78" cy="98" r="19" fill="#fff" stroke="#2c1d4d" strokeWidth="5" />
      <circle cx="122" cy="98" r="19" fill="#fff" stroke="#2c1d4d" strokeWidth="5" />
      <line x1="97" y1="98" x2="103" y2="98" stroke="#2c1d4d" strokeWidth="5" />
      {happy ? (
        <>
          <path d="M68 100 q10 -12 20 0" stroke="#2c1d4d" strokeWidth="5" fill="none" strokeLinecap="round" />
          <path d="M112 100 q10 -12 20 0" stroke="#2c1d4d" strokeWidth="5" fill="none" strokeLinecap="round" />
        </>
      ) : (
        <>
          <circle cx={thinking ? 82 : 78} cy={thinking ? 92 : 99} r={oops ? 4 : 7} fill="#2c1d4d" />
          <circle cx={thinking ? 126 : 122} cy={thinking ? 92 : 99} r={oops ? 4 : 7} fill="#2c1d4d" />
        </>
      )}
      {/* brows */}
      {thinking && <path d="M104 72 q16 -10 30 0" stroke="#2c1d4d" strokeWidth="5" fill="none" strokeLinecap="round" />}
      {oops && <path d="M62 72 l22 8 M138 72 l-22 8" stroke="#2c1d4d" strokeWidth="5" strokeLinecap="round" />}
      {/* mouth */}
      {speaking ? (
        <motion.ellipse cx="100" cy="140" rx="12" ry="8" fill="#3a1a52" animate={reduce ? undefined : { ry: [3, 10, 4, 9, 3] }} transition={{ duration: 0.7, repeat: Infinity }} />
      ) : happy ? (
        <path d="M80 132 q20 28 40 0z" fill="#3a1a52" />
      ) : oops ? (
        <path d="M84 146 q16 -14 32 0" stroke="#3a1a52" strokeWidth="5" fill="none" strokeLinecap="round" />
      ) : thinking ? (
        <circle cx="100" cy="142" r="6" fill="#3a1a52" />
      ) : (
        <path d="M82 136 q18 16 36 0" stroke="#3a1a52" strokeWidth="5" fill="none" strokeLinecap="round" />
      )}
      {/* cheeks */}
      <circle cx="62" cy="128" r="7" fill="#ff9ac0" opacity="0.6" />
      <circle cx="138" cy="128" r="7" fill="#ff9ac0" opacity="0.6" />
    </svg>
  )
}

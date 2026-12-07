import { useState } from 'react'
import { SIGN, signHeightFor, signWidthFor, type HouseSpec } from '../utils/houseSpecs'
import { formatCompact, formatSize } from '../utils/format'
import type { FolderView } from '../data/types'

interface Props {
  folder: FolderView
  spec: HouseSpec
  zoom: number
  hovered?: boolean
  onClick?: () => void
  onDoubleClick?: () => void
  onHover?: (v: boolean) => void
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * The reusable wooden signboard (/assets/folder-signboard.png) with the folder name and
 * size / file count as live text on its parchment face. It stands on the grass tile beside
 * the house; the parent positions its origin (the sign's feet) there. The sign grows a little
 * when the map is zoomed out, and the text keeps a minimum on-screen size.
 */
export function FolderSignboard({ folder, spec, zoom, hovered, onClick, onDoubleClick, onHover }: Props) {
  const [failed, setFailed] = useState(false)
  const scale = clamp(0.45 / zoom, 1, SIGN.maxScale)
  const W = signWidthFor(spec)
  const H = signHeightFor(spec)
  const k = W / SIGN.box.w
  const px = scale * zoom // world px -> screen px
  const faceW = SIGN.face.w * W
  const CH = 0.56 // average glyph width / font size for bold sans text
  const want = { name: clamp(9 / px, 11, 17), meta: clamp(7 / px, 8, 12) }
  const size = formatSize(folder.sizeBytes), count = formatCompact(folder.fileCount)
  // Prefer "12 GB · 340 files"; drop the word "files" when the face is too narrow for it at a readable size.
  const long = `${size} · ${count} files`
  const metaFs = Math.min(want.meta, faceW / (long.length * CH))
  const useShort = metaFs < want.meta * 0.68
  const meta = useShort ? `${size} · ${count}` : long
  const metaFinal = useShort ? Math.min(want.meta, faceW / (meta.length * CH)) : metaFs
  const nameFs = Math.max(Math.min(want.name, faceW / (folder.name.length * CH)), want.name * 0.5)
  const label = `${folder.name}, ${formatSize(folder.sizeBytes)}, ${folder.fileCount} files`

  const text = (
    <div
      className="absolute flex flex-col items-center justify-center text-center"
      style={{
        left: (SIGN.face.cx - SIGN.face.w / 2) * W,
        top: (SIGN.face.cy - SIGN.face.h / 2) * H,
        width: SIGN.face.w * W,
        height: SIGN.face.h * H,
        transform: `skewY(${SIGN.skewDeg}deg)`,
        color: '#4a2d12',
        textShadow: '0 1px 0 rgba(255,244,214,0.85)',
      }}
    >
      <div className="w-full truncate font-bold" style={{ fontSize: nameFs, lineHeight: 1.1 }}>{folder.name}</div>
      <div className="w-full truncate font-semibold" style={{ fontSize: metaFinal, lineHeight: 1.15, opacity: 0.85 }}>{meta}</div>
    </div>
  )

  return (
    <div
      title={label}
      aria-label={label}
      className="absolute"
      style={{ left: SIGN.dx, top: SIGN.dy, width: 0, height: 0 }}
    >
      <div
        className="absolute cursor-pointer"
        style={{ left: -W / 2, top: -H, width: W, height: H, transformOrigin: '50% 100%', transform: `scale(${scale})`, pointerEvents: 'auto' }}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onPointerEnter={() => onHover?.(true)}
        onPointerLeave={() => onHover?.(false)}
      >
        {failed ? (
          // Simple styled fallback, only when the image cannot be loaded.
          <div
            className="absolute inset-x-0 rounded-md"
            style={{ top: H * 0.2, height: H * 0.5, background: 'linear-gradient(#b98652, #96673a)', border: '2px solid #6b4423', boxShadow: '0 3px 0 #5a3a1c' }}
          />
        ) : (
          <div className="absolute inset-0 overflow-hidden" style={{ filter: hovered ? 'drop-shadow(0 0 8px rgba(255,200,70,0.9))' : 'drop-shadow(0 3px 3px rgba(60,40,15,0.35))' }}>
            <img
              src={SIGN.file}
              alt=""
              draggable={false}
              onError={() => setFailed(true)}
              className="absolute select-none"
              style={{ maxWidth: 'none', width: SIGN.src.w * k, height: SIGN.src.h * k, left: -SIGN.box.x * k, top: -SIGN.box.y * k }}
            />
          </div>
        )}
        {failed ? (
          <div className="absolute inset-x-1 flex flex-col items-center justify-center text-center" style={{ top: H * 0.2, height: H * 0.5, color: '#fff4dc' }}>
            <div className="w-full truncate font-bold" style={{ fontSize: nameFs, lineHeight: 1.1 }}>{folder.name}</div>
            <div className="w-full truncate" style={{ fontSize: metaFinal, lineHeight: 1.15 }}>{meta}</div>
          </div>
        ) : text}
      </div>
    </div>
  )
}

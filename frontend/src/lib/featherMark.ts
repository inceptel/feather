export const FEATHER_BLADE = 'M143 327c-11-55 1-109 42-151 52-53 137-85 227-80-3 50-16 101-43 146l-79 13 59 12a267 267 0 0 1-44 44l-74 4 43 14c-29 17-70 26-107 21l177-191C270 217 201 275 143 327Z'
export const FEATHER_QUILL = 'M93 400c65-83 146-164 251-241C253 245 161 341 113 416c-10 15-32 1-20-16Z'
export const FEATHER_GRADIENT = ['#45d6a8', '#c4fbd4'] as const

let last = ''
/** Browser tab icon: the logo itself, with a small dot while an agent is working. A PNG, because Safari ignores SVG tab icons. */
export function setTabIcon(working: boolean) {
  const key = String(working)
  if (key === last) return
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 64
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  last = key
  const scale = 64 / 366
  ctx.setTransform(scale, 0, 0, scale, -68 * scale, -74 * scale)
  const ink = ctx.createLinearGradient(105, 400, 400, 80)
  ink.addColorStop(0, '#2fc596'); ink.addColorStop(1, '#a5f3c4')
  ctx.fillStyle = ink
  ctx.fill(new Path2D(FEATHER_BLADE)); ctx.fill(new Path2D(FEATHER_QUILL))
  if (working) {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalCompositeOperation = 'destination-out'
    ctx.beginPath(); ctx.arc(50, 50, 14, 0, 7); ctx.fill()
    ctx.globalCompositeOperation = 'source-over'
    ctx.fillStyle = '#4aba6a'
    ctx.beginPath(); ctx.arc(50, 50, 10.5, 0, 7); ctx.fill()
  }
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link) }
  link.type = 'image/png'
  link.removeAttribute('sizes')
  link.href = canvas.toDataURL('image/png')
}

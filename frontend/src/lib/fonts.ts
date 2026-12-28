import { createSignal } from 'solid-js'
import { SHIPPED_FONTS } from './fontFiles.ts'

export type FontKind = 'serif' | 'sans' | 'mono' | 'display' | 'custom'
export interface FontChoice {
  name: string
  kind: FontKind
  /** A shipped file. Without one, the font has to be on the device. */
  url?: string
  /** CSS families to try, when they differ from the name. */
  stack?: string
  /** Evens out faces drawn unusually small. */
  adjust?: number
}

const KEY = 'feather.font.1'
export const DEFAULT_FONT = 'New York'
// Apple only lets New York come from the device. Source Serif is the closest open face elsewhere.
const NEW_YORK = `'New York', '.New York', ui-serif`

export const DEVICE_FONTS: FontChoice[] = [
  { name: DEFAULT_FONT, kind: 'serif', stack: NEW_YORK },
  { name: 'San Francisco', kind: 'sans', stack: `-apple-system, 'SF Pro Text', 'SF Pro'` },
  { name: 'SF Rounded', kind: 'sans', stack: `ui-rounded, 'SF Pro Rounded'` },
  { name: 'SF Mono', kind: 'mono', stack: `ui-monospace, 'SF Mono'` },
  ...(['Georgia', 'Charter', 'Palatino', 'Baskerville', 'Didot', 'Hoefler Text', 'Iowan Old Style', 'Bodoni 72', 'Big Caslon', 'Cochin', 'Times New Roman', 'Cambria', 'Rockwell', 'American Typewriter', 'Superclarendon']
    .map(name => ({ name, kind: 'serif' as const }))),
  ...(['Helvetica Neue', 'Helvetica', 'Avenir Next', 'Avenir', 'Futura', 'Gill Sans', 'Optima', 'Seravek', 'Arial', 'Arial Rounded MT Bold', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Segoe UI', 'Calibri', 'Candara', 'Lucida Grande', 'Ubuntu', 'Cantarell', 'Century Gothic', 'Franklin Gothic Medium']
    .map(name => ({ name, kind: 'sans' as const }))),
  ...(['Menlo', 'Monaco', 'Courier New', 'Consolas', 'Cascadia Code', 'Andale Mono', 'PT Mono'].map(name => ({ name, kind: 'mono' as const }))),
  ...(['Copperplate', 'Papyrus', 'Chalkboard SE', 'Comic Sans MS', 'Marker Felt', 'Noteworthy', 'Bradley Hand', 'Snell Roundhand', 'Brush Script MT', 'Phosphate', 'Impact', 'Luminari', 'Skia', 'Trattatello']
    .map(name => ({ name, kind: 'display' as const }))),
]

const families = (font: FontChoice) => font.stack || `'${font.name.replace(/['"\\;{}]/g, '')}'`
const generic = (kind: FontKind) => kind === 'mono' ? 'monospace' : kind === 'serif' ? 'Georgia, serif' : 'system-ui, sans-serif'

let pen: CanvasRenderingContext2D | null | undefined
/** A missing family falls through to the generic face, so its measurements stay identical. */
export function onDevice(font: FontChoice): boolean {
  pen ??= document.createElement('canvas').getContext('2d')
  if (!pen) return false
  const width = (family: string) => { pen!.font = `72px ${family}`; return pen!.measureText('mmMwWLliI0O&@ fjord').width }
  return ['monospace', 'serif', 'sans-serif'].some(base => width(`${families(font)}, ${base}`) !== width(base))
}

const loading = new Map<string, Promise<void>>()
export function loadFont(font: FontChoice): Promise<void> {
  if (!font.url) return Promise.resolve()
  let job = loading.get(font.name)
  if (!job) {
    const face = new FontFace(font.name, `url(${font.url}) format('woff2')`, { weight: '100 1000', display: 'swap' })
    document.fonts.add(face)
    job = face.load().then(() => {}, error => { loading.delete(font.name); console.warn('[fonts] could not load ' + font.name, error) })
    loading.set(font.name, job)
  }
  return job
}

export const findFont = (name: string): FontChoice =>
  [...DEVICE_FONTS, ...SHIPPED_FONTS].find(f => f.name.toLowerCase() === name.trim().toLowerCase()) || { name: name.trim(), kind: 'custom' }

export function fontStack(font: FontChoice): string {
  return font.name === DEFAULT_FONT ? `${NEW_YORK}, 'Source Serif 4', Georgia, serif` : `${families(font)}, ${generic(font.kind)}`
}

const [fontName, setFontName] = createSignal(DEFAULT_FONT)
export { fontName }

function apply(name: string) {
  const font = findFont(name), root = document.documentElement
  root.style.setProperty('--font-ui', fontStack(font))
  root.style.setProperty('font-size-adjust', font.adjust ? String(font.adjust) : 'none')
  setFontName(font.name)
  void loadFont(font.name === DEFAULT_FONT && !onDevice(font) ? findFont('Source Serif 4') : font)
}

export function chooseFont(name: string) {
  if (!name.trim()) return
  apply(name)
  try { localStorage.setItem(KEY, findFont(name).name) }
  catch (error) { console.warn('[fonts] choice lasts until this window closes', error) }
}

export function startFonts() {
  let saved = ''
  try { saved = localStorage.getItem(KEY) || '' } catch (error) { console.warn('[fonts] saved choice unavailable', error) }
  function restore(name: string | null) {
    const font = findFont(name || DEFAULT_FONT)
    apply(font.url || font.name === DEFAULT_FONT || onDevice(font) ? font.name : DEFAULT_FONT)
  }
  restore(saved)
  window.addEventListener('storage', e => { if (e.key === KEY) restore(e.newValue) })
}

/** Chrome and Edge can list every installed font, after asking. Other browsers can't. */
export const canListFonts = () => 'queryLocalFonts' in window
export async function listInstalledFonts(): Promise<string[]> {
  const fonts = await (window as unknown as { queryLocalFonts: () => Promise<Array<{ family: string }>> }).queryLocalFonts()
  return [...new Set(fonts.map(f => f.family))].filter(f => f && !f.startsWith('.')).sort((a, b) => a.localeCompare(b))
}

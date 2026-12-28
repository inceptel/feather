// Self-hosted variable fonts, all under the SIL Open Font License 1.1.
// The build includes each package's full notice in font-licenses.txt.
import sourceSerif4 from '@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-normal.woff2?url'
import playfairDisplay from '@fontsource-variable/playfair-display/files/playfair-display-latin-wght-normal.woff2?url'
import lora from '@fontsource-variable/lora/files/lora-latin-wght-normal.woff2?url'
import ebGaramond from '@fontsource-variable/eb-garamond/files/eb-garamond-latin-wght-normal.woff2?url'
import inter from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url'
import roboto from '@fontsource-variable/roboto/files/roboto-latin-wght-normal.woff2?url'
import sourceSans3 from '@fontsource-variable/source-sans-3/files/source-sans-3-latin-wght-normal.woff2?url'
import nunito from '@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2?url'
import atkinsonHyperlegibleNext from '@fontsource-variable/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-wght-normal.woff2?url'
import jetbrainsMono from '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?url'
import firaCode from '@fontsource-variable/fira-code/files/fira-code-latin-wght-normal.woff2?url'
import caveat from '@fontsource-variable/caveat/files/caveat-latin-wght-normal.woff2?url'
import type { FontChoice } from './fonts'

export const SHIPPED_FONTS: FontChoice[] = [
  { name: 'Source Serif 4', kind: 'serif', url: sourceSerif4 },
  { name: 'Playfair Display', kind: 'serif', url: playfairDisplay },
  { name: 'Lora', kind: 'serif', url: lora },
  { name: 'EB Garamond', kind: 'serif', url: ebGaramond, adjust: 0.46 },
  { name: 'Inter', kind: 'sans', url: inter },
  { name: 'Roboto', kind: 'sans', url: roboto },
  { name: 'Source Sans 3', kind: 'sans', url: sourceSans3 },
  { name: 'Nunito', kind: 'sans', url: nunito },
  { name: 'Atkinson Hyperlegible Next', kind: 'sans', url: atkinsonHyperlegibleNext },
  { name: 'JetBrains Mono', kind: 'mono', url: jetbrainsMono },
  { name: 'Fira Code', kind: 'mono', url: firaCode },
  { name: 'Caveat', kind: 'display', url: caveat, adjust: 0.44 },
]

// Self-hosted variable fonts. Roboto Slab is Apache 2.0, the rest are OFL 1.1.
// The build includes each package's full notice in font-licenses.txt.
import sourceSerif4 from '@fontsource-variable/source-serif-4/files/source-serif-4-latin-opsz-normal.woff2?url'
import newsreader from '@fontsource-variable/newsreader/files/newsreader-latin-opsz-normal.woff2?url'
import playfairDisplay from '@fontsource-variable/playfair-display/files/playfair-display-latin-wght-normal.woff2?url'
import lora from '@fontsource-variable/lora/files/lora-latin-wght-normal.woff2?url'
import merriweather from '@fontsource-variable/merriweather/files/merriweather-latin-opsz-normal.woff2?url'
import fraunces from '@fontsource-variable/fraunces/files/fraunces-latin-wght-normal.woff2?url'
import ebGaramond from '@fontsource-variable/eb-garamond/files/eb-garamond-latin-wght-normal.woff2?url'
import crimsonPro from '@fontsource-variable/crimson-pro/files/crimson-pro-latin-wght-normal.woff2?url'
import literata from '@fontsource-variable/literata/files/literata-latin-opsz-normal.woff2?url'
import bitter from '@fontsource-variable/bitter/files/bitter-latin-wght-normal.woff2?url'
import robotoSlab from '@fontsource-variable/roboto-slab/files/roboto-slab-latin-wght-normal.woff2?url'
import cormorant from '@fontsource-variable/cormorant/files/cormorant-latin-wght-normal.woff2?url'
import notoSerif from '@fontsource-variable/noto-serif/files/noto-serif-latin-wght-normal.woff2?url'
import vollkorn from '@fontsource-variable/vollkorn/files/vollkorn-latin-wght-normal.woff2?url'
import inter from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url'
import roboto from '@fontsource-variable/roboto/files/roboto-latin-wght-normal.woff2?url'
import openSans from '@fontsource-variable/open-sans/files/open-sans-latin-wght-normal.woff2?url'
import notoSans from '@fontsource-variable/noto-sans/files/noto-sans-latin-wght-normal.woff2?url'
import sourceSans3 from '@fontsource-variable/source-sans-3/files/source-sans-3-latin-wght-normal.woff2?url'
import dmSans from '@fontsource-variable/dm-sans/files/dm-sans-latin-opsz-normal.woff2?url'
import workSans from '@fontsource-variable/work-sans/files/work-sans-latin-wght-normal.woff2?url'
import montserrat from '@fontsource-variable/montserrat/files/montserrat-latin-wght-normal.woff2?url'
import raleway from '@fontsource-variable/raleway/files/raleway-latin-wght-normal.woff2?url'
import nunito from '@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2?url'
import manrope from '@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2?url'
import outfit from '@fontsource-variable/outfit/files/outfit-latin-wght-normal.woff2?url'
import figtree from '@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2?url'
import plusJakartaSans from '@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2?url'
import spaceGrotesk from '@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2?url'
import geist from '@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url'
import rubik from '@fontsource-variable/rubik/files/rubik-latin-wght-normal.woff2?url'
import karla from '@fontsource-variable/karla/files/karla-latin-wght-normal.woff2?url'
import lexend from '@fontsource-variable/lexend/files/lexend-latin-wght-normal.woff2?url'
import quicksand from '@fontsource-variable/quicksand/files/quicksand-latin-wght-normal.woff2?url'
import comfortaa from '@fontsource-variable/comfortaa/files/comfortaa-latin-wght-normal.woff2?url'
import sora from '@fontsource-variable/sora/files/sora-latin-wght-normal.woff2?url'
import urbanist from '@fontsource-variable/urbanist/files/urbanist-latin-wght-normal.woff2?url'
import bricolageGrotesque from '@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2?url'
import libreFranklin from '@fontsource-variable/libre-franklin/files/libre-franklin-latin-wght-normal.woff2?url'
import atkinsonHyperlegibleNext from '@fontsource-variable/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-wght-normal.woff2?url'
import jetbrainsMono from '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?url'
import firaCode from '@fontsource-variable/fira-code/files/fira-code-latin-wght-normal.woff2?url'
import geistMono from '@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?url'
import oswald from '@fontsource-variable/oswald/files/oswald-latin-wght-normal.woff2?url'
import caveat from '@fontsource-variable/caveat/files/caveat-latin-wght-normal.woff2?url'
import dancingScript from '@fontsource-variable/dancing-script/files/dancing-script-latin-wght-normal.woff2?url'
import orbitron from '@fontsource-variable/orbitron/files/orbitron-latin-wght-normal.woff2?url'
import cinzel from '@fontsource-variable/cinzel/files/cinzel-latin-wght-normal.woff2?url'
import pixelifySans from '@fontsource-variable/pixelify-sans/files/pixelify-sans-latin-wght-normal.woff2?url'
import exo2 from '@fontsource-variable/exo-2/files/exo-2-latin-wght-normal.woff2?url'
import type { FontChoice } from './fonts'

export const SHIPPED_FONTS: FontChoice[] = [
  { name: 'Source Serif 4', kind: 'serif', url: sourceSerif4 },
  { name: 'Newsreader', kind: 'serif', url: newsreader },
  { name: 'Playfair Display', kind: 'serif', url: playfairDisplay },
  { name: 'Lora', kind: 'serif', url: lora },
  { name: 'Merriweather', kind: 'serif', url: merriweather },
  { name: 'Fraunces', kind: 'serif', url: fraunces },
  { name: 'EB Garamond', kind: 'serif', url: ebGaramond, adjust: 0.46 },
  { name: 'Crimson Pro', kind: 'serif', url: crimsonPro, adjust: 0.46 },
  { name: 'Literata', kind: 'serif', url: literata },
  { name: 'Bitter', kind: 'serif', url: bitter },
  { name: 'Roboto Slab', kind: 'serif', url: robotoSlab },
  { name: 'Cormorant', kind: 'serif', url: cormorant, adjust: 0.46 },
  { name: 'Noto Serif', kind: 'serif', url: notoSerif },
  { name: 'Vollkorn', kind: 'serif', url: vollkorn },
  { name: 'Inter', kind: 'sans', url: inter },
  { name: 'Roboto', kind: 'sans', url: roboto },
  { name: 'Open Sans', kind: 'sans', url: openSans },
  { name: 'Noto Sans', kind: 'sans', url: notoSans },
  { name: 'Source Sans 3', kind: 'sans', url: sourceSans3 },
  { name: 'DM Sans', kind: 'sans', url: dmSans },
  { name: 'Work Sans', kind: 'sans', url: workSans },
  { name: 'Montserrat', kind: 'sans', url: montserrat },
  { name: 'Raleway', kind: 'sans', url: raleway },
  { name: 'Nunito', kind: 'sans', url: nunito },
  { name: 'Manrope', kind: 'sans', url: manrope },
  { name: 'Outfit', kind: 'sans', url: outfit },
  { name: 'Figtree', kind: 'sans', url: figtree },
  { name: 'Plus Jakarta Sans', kind: 'sans', url: plusJakartaSans },
  { name: 'Space Grotesk', kind: 'sans', url: spaceGrotesk },
  { name: 'Geist', kind: 'sans', url: geist },
  { name: 'Rubik', kind: 'sans', url: rubik },
  { name: 'Karla', kind: 'sans', url: karla },
  { name: 'Lexend', kind: 'sans', url: lexend },
  { name: 'Quicksand', kind: 'sans', url: quicksand },
  { name: 'Comfortaa', kind: 'sans', url: comfortaa },
  { name: 'Sora', kind: 'sans', url: sora },
  { name: 'Urbanist', kind: 'sans', url: urbanist },
  { name: 'Bricolage Grotesque', kind: 'sans', url: bricolageGrotesque },
  { name: 'Libre Franklin', kind: 'sans', url: libreFranklin },
  { name: 'Atkinson Hyperlegible Next', kind: 'sans', url: atkinsonHyperlegibleNext },
  { name: 'JetBrains Mono', kind: 'mono', url: jetbrainsMono },
  { name: 'Fira Code', kind: 'mono', url: firaCode },
  { name: 'Geist Mono', kind: 'mono', url: geistMono },
  { name: 'Oswald', kind: 'display', url: oswald },
  { name: 'Caveat', kind: 'display', url: caveat, adjust: 0.44 },
  { name: 'Dancing Script', kind: 'display', url: dancingScript, adjust: 0.44 },
  { name: 'Orbitron', kind: 'display', url: orbitron },
  { name: 'Cinzel', kind: 'display', url: cinzel },
  { name: 'Pixelify Sans', kind: 'display', url: pixelifySans },
  { name: 'Exo 2', kind: 'display', url: exo2 },
]

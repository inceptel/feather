// Keep the note with its attachment. Removing the image removes its timestamp,
// and typing, switching tabs or restoring a draft cannot change its source.
export interface FrameNote { path: string; seconds: number }
export interface FrameTarget {
  accept: (frame: FrameNote, jpeg: Blob) => boolean
  ready: () => boolean
  pending?: Promise<boolean>
}

export function timecode(seconds: number) {
  const ms = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds * 1000 : 0))
  const pad = (n: number) => String(Math.floor(n)).padStart(2, '0')
  return pad(ms / 3600000) + ':' + pad(ms / 60000 % 60) + ':' + pad(ms / 1000 % 60) +
    '.' + String(ms % 1000).padStart(3, '0')
}

export function frameName(note: FrameNote) {
  const base = note.path.split('/').pop()?.replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N}._-]/gu, '_') || 'film'
  return base.slice(0, 60) + '-' + timecode(note.seconds).replace(/:/g, '-') + '.jpg'
}
export function frameLabel(note: FrameNote) {
  return timecode(note.seconds) + ' · ' + note.path.split('/').pop()
}
export function frameCaption(note: FrameNote) {
  return 'Frame at ' + timecode(note.seconds) + ' from ' + note.path.replace(/[\u0000-\u001f\u007f]/g, ' ')
}

// The reader and the desktop drawer are outside the transcript. Only their
// originating composer can take a frame. Never fall back to the current chat.
const destinations = new Map<string, FrameTarget>()
export function registerFrames(id: string, sink: FrameTarget) {
  destinations.set(id, sink)
  return () => { if (destinations.get(id) === sink) destinations.delete(id) }
}
export function frameTarget(id?: string) {
  return id ? destinations.get(id) : undefined
}

// Only wait on work already requested by a pause. A delayed JPEG must not
// arrive in a new draft moments after its message was sent.
export async function readyForMessage(id: string) {
  const sink = frameTarget(id)
  if (!sink?.pending) return true
  const task = sink.pending
  return await task && sink === frameTarget(id) && (!sink.pending || sink.pending === task)
}

export async function videoFrame(video: HTMLVideoElement): Promise<Blob> {
  const {videoWidth: width, videoHeight: height} = video
  if (!width || !height || video.readyState < 2) throw new Error('No decoded frame')
  const scale = Math.min(1, 1920 / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const g = canvas.getContext('2d', {alpha:false})
  if (!g) throw new Error('Cannot capture the frame')
  g.drawImage(video, 0, 0, canvas.width, canvas.height)
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Frame encoding failed')), 'image/jpeg', 0.92)
  })
}

type Analysis = {
  frameSec: number
  rms: Float32Array
  duration: number
  silenceThreshold: number
}

const analysisCache = new Map<string, Analysis>()

function percentile(values: Float32Array, p: number) {
  const arr = Array.from(values).sort((a, b) => a - b)
  if (!arr.length) return 0
  const idx = Math.min(arr.length - 1, Math.max(0, Math.floor((p / 100) * arr.length)))
  return arr[idx]
}

async function decodeAudio(videoUrl: string): Promise<AudioBuffer> {
  const res = await fetch(videoUrl)
  if (!res.ok) throw new Error(`Failed to fetch media: ${res.status}`)
  const arrayBuffer = await res.arrayBuffer()
  const ctx = new AudioContext()
  try {
    return await ctx.decodeAudioData(arrayBuffer)
  } finally {
    await ctx.close()
  }
}

function buildAnalysis(buffer: AudioBuffer): Analysis {
  const frameSec = 0.005 // 5ms
  const frameSamples = Math.max(1, Math.floor(buffer.sampleRate * frameSec))
  const data = buffer.getChannelData(0)
  const frames = Math.ceil(data.length / frameSamples)
  const rms = new Float32Array(frames)

  for (let f = 0; f < frames; f++) {
    const start = f * frameSamples
    const end = Math.min(start + frameSamples, data.length)
    let sum = 0
    for (let i = start; i < end; i++) sum += data[i] * data[i]
    rms[f] = Math.sqrt(sum / Math.max(1, end - start))
  }

  const p20 = percentile(rms, 20)
  const p50 = percentile(rms, 50)
  const silenceThreshold = Math.max(0.001, Math.min(p50 * 0.35, p20 * 1.4 || p50 * 0.25))

  return { frameSec, rms, duration: buffer.duration, silenceThreshold }
}

export async function preloadWaveformAnalysis(cacheKey: string, videoUrl: string) {
  if (!cacheKey || !videoUrl || analysisCache.has(cacheKey)) return
  try {
    const audio = await decodeAudio(videoUrl)
    analysisCache.set(cacheKey, buildAnalysis(audio))
  } catch {
    // best effort only
  }
}

function findSilenceBoundary(analysis: Analysis, targetTime: number, direction: 'left' | 'right', windowSec = 0.18) {
  const { rms, frameSec, silenceThreshold, duration } = analysis
  const center = Math.floor(Math.max(0, Math.min(duration, targetTime)) / frameSec)
  const radius = Math.max(1, Math.floor(windowSec / frameSec))

  let bestIdx = center
  let bestScore = Number.POSITIVE_INFINITY

  for (let d = 0; d <= radius; d++) {
    const idx = direction === 'left' ? center - d : center + d
    if (idx < 0 || idx >= rms.length) continue

    const amp = rms[idx]
    const distPenalty = d * 0.0005
    const ampPenalty = amp
    const score = ampPenalty + distPenalty

    if (amp <= silenceThreshold && score < bestScore) {
      bestScore = score
      bestIdx = idx
      if (d > 4) break
    }
  }

  return Math.max(0, Math.min(duration, bestIdx * frameSec))
}

export function snapDeleteWindow(
  cacheKey: string,
  approxStart: number,
  approxEnd: number,
): { start: number; end: number } {
  const analysis = analysisCache.get(cacheKey)
  if (!analysis) return { start: approxStart, end: approxEnd }

  const start = findSilenceBoundary(analysis, approxStart, 'left')
  const end = findSilenceBoundary(analysis, approxEnd, 'right')

  if (end <= start + 0.01) return { start: approxStart, end: approxEnd }
  return { start, end }
}

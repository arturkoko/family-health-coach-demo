export const voiceMaxBytes = 1_200_000
export const voiceMaxSeconds = 60

export const audioFormats = {
  'audio/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
} as const

export type AudioFormat = typeof audioFormats[keyof typeof audioFormats]
export type Transcription = { text:string }

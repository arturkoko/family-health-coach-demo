import { transcribeVoice } from '@/adapters/hermes'
import { audioFormats, voiceMaxBytes } from '@/domain/voice'
import { actorFromContext } from '@/server/coach-adapter'
import { authorized } from '@/server/context'
import { today } from '@/server/dashboard'
import { endpoint, HttpError, reply, sameOrigin } from '@/server/http'

async function readRecording(request:Request) {
  if (Number(request.headers.get('content-length')) > voiceMaxBytes) {
    throw new HttpError(413,'Die Sprachaufnahme ist zu groß.')
  }
  const reader = request.body?.getReader()
  if (!reader) throw new HttpError(422,'Die Aufnahme enthält keinen Ton.')
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { done,value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > voiceMaxBytes) {
        await reader.cancel()
        throw new HttpError(413,'Die Sprachaufnahme ist zu groß.')
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  if (!length) throw new HttpError(422,'Die Aufnahme enthält keinen Ton.')
  return Buffer.concat(chunks,length)
}

export function POST(request:Request) {
  return endpoint(async () => {
    sameOrigin(request)
    const ctx = await authorized()
    if (String(ctx.revision) !== request.headers.get('x-context-revision')) {
      throw new HttpError(409,'Die aktive Person hat gewechselt.')
    }
    const mime = request.headers.get('content-type')?.split(';',1)[0].toLowerCase()
    const format = mime && Object.hasOwn(audioFormats,mime) ? audioFormats[mime as keyof typeof audioFormats] : undefined
    if (!format) throw new HttpError(415,'Der Browser hat ein nicht unterstütztes Audioformat aufgenommen.')
    const audio = await readRecording(request)
    const actor = await actorFromContext(ctx,today(),crypto.randomUUID())
    const result = await transcribeVoice(actor,format,audio)
    if (!result) throw new HttpError(503,'Die Spracherkennung ist gerade nicht verfügbar. Du kannst dein Essen eintippen.')
    if (!result.text) throw new HttpError(422,'Ich habe keine Sprache erkannt. Versuche es noch einmal.')
    return reply(result)
  })
}

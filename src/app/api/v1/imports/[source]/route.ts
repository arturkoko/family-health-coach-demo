import { endpoint, reply } from '@/server/http'
import { importKind, receiveImport } from '@/server/imports'

export function POST(request:Request,{params}:{params:Promise<{ source:string }>}) {
  return endpoint(async () => reply(await receiveImport(request,importKind.parse((await params).source)),202))
}

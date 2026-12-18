import type { Agent } from '@nomix-ai/nomix-harness/plugin/agent'
import type { FileAttachmentRef } from '@nomix-ai/nomix-harness/plugin/attachment'
import type { RagFlowBusinessClient } from '../src/client.js'

export function sessionFiles(agent: Agent): FileAttachmentRef[] {
  return agent.session.deriveMessages().flatMap(message => message.role === 'user'
    ? message.content.flatMap(block => block.type === 'file' ? [block.attachment] : [])
    : [])
}

function attachments(agent: Agent) {
  const store = agent.ctx.get('attachments', true)
  if (!store) throw new Error('Missing Harness attachment service')
  return store
}

export async function upload(agent: Agent, client: RagFlowBusinessClient, dataset: string, attachmentId: string, name: string, signal: AbortSignal) {
  const ref = sessionFiles(agent).find(file => file.attachmentId === attachmentId && file.name === name)
  if (!ref) throw new TypeError('Choose a file attached to this session')
  const chunks: Uint8Array<ArrayBuffer>[] = []
  for await (const data of attachments(agent).readFileStream(ref, signal)) chunks.push(new Uint8Array(data))
  signal.throwIfAborted()
  return client.documents.upload(dataset, [{ displayName: ref.name, body: new Blob(chunks) }], { signal })
}

export async function download(agent: Agent, client: RagFlowBusinessClient, dataset: string, document: string, signal: AbortSignal) {
  const metadata = await client.documents.get(dataset, document, { signal })
  const file = metadata.data?.docs.find(item => item.id === document)
  if (!file) throw new TypeError('Missing RAGFlow document')
  const response = await client.documents.download(dataset, document, { signal })
  if (!response.body) throw new Error('Missing file response')
  return attachments(agent).saveFileStream({ name: file.name, data: response.body, signal })
}

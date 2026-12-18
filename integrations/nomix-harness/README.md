# Nomix RAGFlow

[中文](README.zh.md) · [Server SDK](contracts/SERVER-SDK.md)

Version 1.2.0 provides a standalone server SDK and a Nomix Harness 0.2.12 plugin for RAGFlow v1.1.0 OSS. Both paths use the same native HTTP client. Install the SDK with `npm install @nomix-ai/nomix-ragflow@1.2.0`. The SDK has no required Harness runtime dependency.

```ts
import { RagFlowBusinessClient } from '@nomix-ai/nomix-ragflow'

const client = new RagFlowBusinessClient({
  baseURL: 'http://127.0.0.1:9380',
  accessToken: () => process.env.RAGFLOW_API_KEY!,
})
const result = await client.datasets.list({ page: 1, page_size: 10 })
console.log(result.data?.map(dataset => dataset.name))
```

Run `npm pack @nomix-ai/nomix-ragflow@1.2.0`. Install the tarball with `nomix plugin --profile <profile> add <tarball>`. Configure the API key in Harness credentials and enable the bundle with a profile patch. Use your service root without `/api/v1`, credential reference and Agent preset.

```yaml
- id: knowledge
  disabled: false
  config:
    baseURL: http://127.0.0.1:9380
    apiKeyRef: RAGFLOW_API_KEY
    agentToolsets:
      - agentPreset: researcher
        toolset: read
    requestTimeoutMs: 60000
    inlineResultMaxBytes: 32768
```

The plugin registers in-process tools via Cordis. Harness manages credentials, execution policies, attachments and spill storage. No additional service or remote methods are required. Only enable tools for Agents trusted with the key's permissions.

- `read` supports retrieval, dataset, document and chunk queries, structure graphs and downloads.
- `write` adds session file uploads, document updates, parsing and chunk creation and updates.
- `admin` adds dataset creation and updates and individual resource deletion.

For example, invoke `knowledge_search` with `{"dataset_ids":["dataset-id"],"question":"your question"}`. Use `knowledge_attachment_list` to select a user file from this session and pass its `attachmentId` as `attachment_id` and its exact `name` to `knowledge_document_upload`. Downloads are stored through Harness attachments. Large JSON results are saved in the session spill store.

Run `npm run verify` for local checks and CLI profile tests using an isolated HTTP fixture. For live SDK and installed CLI tool tests, use a disposable instance with registration enabled and a working embedding model. Remove the test instance afterwards to discard test tenants and data.

```powershell
$env:NOMIX_TEST_RAGFLOW_URL = 'http://127.0.0.1:19486'
$env:NOMIX_TEST_EMBEDDING = 'BAAI/bge-small-en-v1.5@Builtin'
npm run test:ragflow
npm run test:e2e
```

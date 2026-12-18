# Nomix RAGFlow

[中文](README.zh.md) · [Server SDK](contracts/SERVER-SDK.md) · [Gateway integration](contracts/GATEWAY-INTEGRATION.md) · [OpenAPI](contracts/knowledge-gateway.openapi.json)

## Server SDK

On Node.js 22.19+ (22.x) or 24+, run `npm install @nomix-ai/nomix-ragflow@1.2.1`. The SDK works independently of Harness. A trusted backend calls RAGFlow v1.1.0 OSS with a server-side API key. Supply the service root without `/api/v1`.

```ts
import { RagFlowBusinessClient } from '@nomix-ai/nomix-ragflow'

const client = new RagFlowBusinessClient({
  baseURL: 'http://127.0.0.1:9380',
  accessToken: () => process.env.RAGFLOW_API_KEY!,
})
const result = await client.datasets.list({ page: 1, page_size: 10 })
console.log(result.data?.map(dataset => dataset.name))
```

## Nomix Harness 0.2.12

**Upgrading from 1.2.0 requires a plugin configuration change.** Replace the direct RAGFlow connection with the gateway configuration below and bind each session to a business identity. Keep the RAGFlow API key on the gateway backend.

Download the package with `npm pack @nomix-ai/nomix-ragflow@1.2.1` and install it with `nomix plugin --profile <profile> add <tarball>`. The bundle registers session identity and knowledge services. The HTTP provider and Agent tools start disabled.

Configure the Gateway service token in Harness credentials. Update the profile with the business Gateway root, credential reference, supported operations and a preset that exists in your profile.

```yaml
- id: knowledge-gateway
  disabled: false
  config:
    gatewayBaseURL: https://knowledge.example.com
    serviceTokenRef: KNOWLEDGE_SERVICE_TOKEN
    operations: [listSpaces, getSpace, listDocuments, getDocument, search, getCitation]
- id: knowledge
  disabled: false
  config:
    agentToolsets:
      - agentPreset: reader
        toolset: read
```

The trusted host binds a stable, tenant-qualified `principalId`, a signed assertion and its expiry to each session. Use a new session for a different principal. The Gateway verifies both credentials and checks each user's access before using the SDK. Keep the RAGFlow API key in the backend. Enable exactly one available provider. If the host supplies its own provider, leave `knowledge-gateway` disabled.

File operations are opt-in. Upload and replacement require a business `fileResourceId`. The download tool reports availability. The business application authorizes the actual download and delivers the file.

Run `npm run verify` from the integration source directory for package and isolated profile checks. See the [integration guide](contracts/GATEWAY-INTEGRATION.md) for live tests on a disposable instance.

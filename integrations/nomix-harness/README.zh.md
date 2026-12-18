# Nomix RAGFlow

[English](README.md) · [服务端 SDK](contracts/SERVER-SDK.md) · [业务网关接入](contracts/GATEWAY-INTEGRATION.md) · [OpenAPI](contracts/knowledge-gateway.openapi.json)

## 服务端 SDK

使用 Node.js 22.19 及以上的 22.x 版本，或 Node.js 24 及以上版本。业务项目执行 `npm install @nomix-ai/nomix-ragflow@1.2.1` 安装 SDK。SDK 可独立使用，无需安装 Harness。业务后端保管 RAGFlow API Key，调用 RAGFlow v1.1.0 开源版。服务根地址省略 `/api/v1`。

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

**从 1.2.0 升级需要迁移插件配置。** 将直连 RAGFlow 的配置替换为下方的业务网关配置，并为每个会话绑定业务身份。RAGFlow API Key 由网关后端保管。

执行 `npm pack @nomix-ai/nomix-ragflow@1.2.1` 下载安装包，再用 `nomix plugin --profile <profile> add <tarball>` 安装。组合包注册会话身份和知识服务。HTTP 提供方与 Agent 工具默认关闭。

将业务网关服务令牌配置在 Harness 凭据服务中。在配置补丁里填写业务网关根地址、凭据引用、已实现的操作和实际存在的 Agent 预设。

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

可信宿主为每个会话绑定稳定的主体标识 `principalId`、签名断言和过期时间。换主体须新建会话。网关校验服务令牌和用户断言，按当前用户权限确定资源范围，再由业务后端调用 SDK。RAGFlow API Key 仅存放在业务后端。每个作用域应恰好有一个可用的知识服务提供方。使用自定义提供方时保持 `knowledge-gateway` 关闭。

文件操作需要显式启用。上传和替换使用业务文件编号 `fileResourceId`。下载工具仅确认可下载状态，文件由业务应用重新鉴权后交付。

在集成源码目录执行 `npm run verify` 检查包和隔离的 Harness 配置。真实服务测试需要可销毁的独立实例，详见[业务网关接入](contracts/GATEWAY-INTEGRATION.md)。

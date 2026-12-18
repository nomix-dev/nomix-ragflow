# Harness 业务知识网关接入

本文对应 `@nomix-ai/nomix-ragflow@1.2.1`，适用于 Nomix Harness 0.2.12 和 RAGFlow v1.1.0 开源版。

Harness 工具通过 `ctx.knowledge.execute` 调用单个操作。每次调用都会检查当前提供方和会话绑定。内置 HTTP 提供方把业务 ID 和会话凭据发送至业务网关。网关负责身份验证、权限、业务 ID 映射和审计，通过[服务端 SDK](SERVER-SDK.md)访问 RAGFlow。部署方提供业务网关及断言签发服务。完整路由见 [OpenAPI](knowledge-gateway.openapi.json)。

## 1. 启用服务与工具

按[安装示例](../README.zh.md)添加组合包。默认启用 `business-identity` 和 `knowledge-service`。启用 `knowledge-gateway` 和 `knowledge` 前，在 Harness 凭据服务中配置业务网关服务令牌。RAGFlow API Key 留在网关后端。

| 配置 | 作用 |
| --- | --- |
| `knowledge-gateway.gatewayBaseURL` | 网关根地址，可带反向代理前缀。客户端追加 `/internal/v1/knowledge`。使用 HTTPS，仅本机回环地址允许 HTTP。禁止地址中携带凭据、查询串或片段 |
| `knowledge-gateway.serviceTokenRef` | Harness 服务令牌引用，每次请求解析 |
| `knowledge-gateway.operations` | 提供方支持的操作键列表，显式配置会替换默认集合。省略时启用清单中 `optional: false` 的操作 |
| `knowledge-gateway.artifactMaxBytes` | 网关响应正文上限，默认 10 MiB，最大 64 MiB |
| `knowledge.agentToolsets` | 将唯一的 `agentPreset` 映射至 `read`、`write` 或 `admin`。写入包含读取，管理包含全部级别。未匹配的预设不注册知识工具 |
| `requestTimeoutMs` | 在网关和工具各自的 `config` 中设置。两者默认均为 60 秒，网关最多 300 秒 |

工具取预设级别与提供方能力的交集。用 `@nomix-ai/nomix-ragflow/manifest` 导出的 `operations` 查看操作键、工具名、动作、风险和审批提示。例如 `search` 对应 `knowledge_search`，调用参数为 `{"input":{"query":"交付规范","knowledgeSpaceIds":["manuals"]}}`。按需启用结构查询、分块、解析、停止和任务管理等可选操作。声明能力前落实对应路由、授权和审批。清单中的 `approval: 'ask'` 供宿主策略使用，业务端仍需验证审批记录及适用对象。

## 2. 绑定业务身份

宿主从可信业务服务取得与当前 Harness 会话绑定的签名断言和过期时间。以下示例适用于一次独占绑定，时间单位为 Unix 秒。

```ts
import type { BusinessIdentityRuntime } from '@nomix-ai/nomix-ragflow/business-identity'

async function withIdentity<T>(
  identity: BusinessIdentityRuntime,
  sessionId: string,
  credential: { principalId: string; accessToken: string; expiresAt: string },
  run: () => Promise<T>,
) {
  const release = identity.bindSession({
    sessionId,
    principalId: credential.principalId,
    userAssertion: credential.accessToken,
    expiresAtEpochSeconds: Math.floor(Date.parse(credential.expiresAt) / 1000),
  })
  try {
    return await run()
  } finally {
    release()
  }
}
```

从当前 Agent 作用域取得 `businessIdentity`，使用 `agent.id` 作为 `sessionId`。`principalId` 是可信宿主根据已认证身份给出的稳定标识，应能区分不同租户和业务主体。它只用于本地会话归属检查。网关从验签后的断言确定真实主体，每次请求校验会话归属、权限和资源范围。模型不提供身份字段。

同一主体可续期，旧的释放函数不会清除新绑定。登出时调用 `revokeSession(sessionId)` 并在业务端撤销断言。释放、撤销或过期后只保留会话归属，换主体需新建会话。Agent、会话销毁或服务卸载时清理内存记录。宿主在恢复或派生会话前须核实主体对原会话和历史数据的访问权。

## 3. 实现 HTTP 接口

每次请求使用以下请求头。

| 请求头 | 网关检查 |
| --- | --- |
| `Authorization: Bearer <service-token>` | 认证调用服务 |
| `X-User-Assertion` | 验证签名、签发方、受众、有效期、撤销状态和业务身份 |
| `X-Harness-Session-Id` | 与已签名的会话标识核对，拒绝跨会话复用 |
| `X-Tool-Call-Id`、`X-Request-Id` | 关联工具调用、请求和审计事件 |
| `Idempotency-Key` | 写操作使用。内置工具按会话、工具调用 ID 和工具名生成，网关按业务主体、操作及请求内容判断重复或冲突 |

网关先检查当前主体的动作权限与数据范围，再把获准的业务 ID 映射到原生数据集、文档或分块。检索未指定范围时只搜索已授权资源。无权限范围时直接返回空 `hits`，避免将空过滤条件传给检索服务。显式越权请求应拒绝。引用、下载、分块和异步操作均需回查所属资源及当前权限。

例如 `POST /internal/v1/knowledge/search` 的正文是 `{"query":"交付规范","knowledgeSpaceIds":["manuals"]}`。成功响应示例如下，`requestId` 原样回传请求头值。

```json
{
  "data": {
    "hits": [
      { "citationId": "c-1", "documentId": "doc-1", "content": "交付包需包含验收单。" }
    ]
  },
  "meta": {
    "success": true,
    "traceId": "trace-1",
    "requestId": "request-1",
    "timestamp": "2026-01-01T00:00:00Z",
    "apiVersion": "v1",
    "error": null,
    "pagination": null
  }
}
```

空间和文档列表在 `data.items` 返回记录，`meta.pagination` 包含 `page`、`pageSize`、`totalItems`、`totalPages`、`hasNext`。默认第 1 页、每页 20 条。文档列表项使用 `knowledgeSpaceId`，文档详情使用 `spaceId`。按路径查询时保持响应中的资源 ID 与请求一致。

结构查询返回 `nodes` 数组，每项包含 `nodeId`、`title`，可附带 `parentId`、`content`。分块查询、新增和更新返回 `chunkId`、`content`，可附带 `documentId`、`available`。分块列表使用 `items` 返回这些记录，可附带 `total`。删除分块返回 `chunkId`。启动或停止解析返回 `documentId`、`status`，异步受理可附带 `operationId`。

## 4. 文件、失败与审计

- 业务宿主接收文件，返回 `fileResourceId`。只在能校验文件归属、用途和目标资源写权限时启用 `uploadDocument`、`replaceDocument`。工具通过 JSON 提交文件编号，例如 `{"input":{"knowledgeSpaceId":"manuals","fileResourceId":"file-1"}}`。网关从企业文件服务读取文件，通过 SDK 上传或替换，返回 `documentId`、`operationId` 和 `status`。插件不访问会话附件。
- 配置好业务端下载入口后显式启用 `requestDownload`。工具 `knowledge_document_download` 调用 `POST /internal/v1/knowledge/documents/{documentId}:request-download`，不发送请求体。成功时仅返回 `{"documentId":"doc-1","fileName":"manual.pdf","downloadAvailable":true}`。用户在企业应用下载时，企业后端再次鉴权并交付文件。网关和自定义提供方不得将下载令牌、签名链接或其他秘密放入工具响应、文件名或元数据。
- 认证失败返回 HTTP 401，越权返回 403，资源不存在返回 404。错误响应使用 `data: null`、`meta.success: false` 及安全的错误码和消息。网关提供方拒绝重定向、超限正文和无效成功响应。工具返回经过处理的错误信息，调用方按失败处理。
- 超时或取消后，先按业务回执或幂等记录确认写入结果。异步受理后按 `operationId` 查询状态，重试操作返回新的 `operationId` 和原任务的 `parentOperationId`。业务端保存版本检查和审批依据。
- 网关审计记录主体、会话、工具调用、请求与跟踪 ID、动作、资源、授权决定及结果。避免记录令牌、断言、API Key、签名链接和文件正文。对返回给模型的检索内容和大结果存储分别执行数据访问控制。

## 5. 自定义知识服务

每个 Cordis 作用域只注册一个提供方。使用自定义提供方时关闭内置 `knowledge-gateway`，通过 `ctx.knowledge.registerProvider` 注册，卸载时释放注册。再次注册会被拒绝，工具安装失败会回滚本次注册。

自定义提供方在 `handlers` 中注册支持的操作。每个处理函数的第一个参数是本次调用的上下文，其余参数按 `KnowledgeOperations` 定义。处理函数通过 `operation.identity` 获取当前会话身份，通过 `operation.credentials.resolve(ref)` 读取所需的服务凭据。企业接口负责验证签名断言和数据权限。只读请求接受可选的 `ReadOptions`，写请求必须传入含幂等键的 `WriteOptions`。

```ts
const release = ctx.knowledge.registerProvider({
  id: 'company',
  handlers: {
    getDocument(operation, documentId) {
      return client.getDocument(documentId, {
        userAssertion: operation.identity.userAssertion,
        signal: operation.signal,
      })
    },
  },
})
```

每次请求都使用本次调用的身份和凭据。处理函数不得跨请求缓存调用上下文。网关和自定义提供方使用相同的结果检查。插件仅返回契约声明的字段，返回值中的键或文本包含本次用户断言或已解析的服务令牌时，插件会拒绝该结果。

使用 `@nomix-ai/nomix-ragflow/knowledge-contract` 的 `knowledgeGatewayRoutes`、`knowledgeGatewaySchemas[route.toolSchema]` 查看每个工具的 `input` 结构。`responseSchemas` 定义网关的 `data` 结构。业务元数据允许自定义字段，网关负责控制可见内容。

## 6. 隔离验证

在集成源码目录运行 `npm run verify`，检查类型、测试、打包、独立 SDK 消费和临时 Harness 配置。默认配置测试使用本地测试服务。

运行真实服务测试前，准备可销毁的 RAGFlow v1.1.0 实例，设置 `NOMIX_TEST_RAGFLOW_URL=http://127.0.0.1:<端口>` 和实例已配置的 `NOMIX_TEST_EMBEDDING`。测试会创建账号、API Key 和数据，测试完成后由运行方销毁专用实例。

- `npm run test:ragflow` 直接测试原生 SDK。
- `npm run test:e2e` 在临时 Harness 配置中加载安装包，经本地测试网关访问真实 RAGFlow，两名用户分别调用全部 28 项工具。测试回读空间与文档变更、文件替换、分块增删改和解析状态，使用未生成图谱的文档检查空结构结果。测试网关维护任务编号和重试关系，调用 RAGFlow 启停解析。测试还检查共享与私有资源、文件归属、引用、下载结果、越权及失效断言，并在两次请求之间收回同一主体的数据权限。业务网关、生产身份签发、审批和审计需要在接入项目中单独验收。

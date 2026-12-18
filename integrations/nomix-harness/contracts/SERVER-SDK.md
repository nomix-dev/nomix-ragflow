# RAGFlow 服务端 SDK

`@nomix-ai/nomix-ragflow` 提供 TypeScript 客户端 `RagFlowBusinessClient`，直接调用 RAGFlow v1.1.0 开源版的 Go HTTP API。服务端 SDK 可以独立使用，无需启动 Harness。使用 Node.js 22.19 及以上的 22.x 版本，或 Node.js 24 及以上版本。

## 连接服务

使用项目已安装的包。根入口导出客户端、错误类和类型，也可按需从 `/client`、`/errors`、`/types` 子路径导入。下面的 TypeScript 示例可放在同一 ESM 文件中。

```ts
import { RagFlowApiError, RagFlowBusinessClient } from '@nomix-ai/nomix-ragflow'

const baseURL = process.env.RAGFLOW_URL
const accessToken = process.env.RAGFLOW_API_KEY
if (!baseURL || !accessToken) throw new Error('请配置 RAGFLOW_URL 和 RAGFLOW_API_KEY')

const client = new RagFlowBusinessClient({ baseURL, accessToken })
const firstPage = await client.datasets.list({ page: 1, page_size: 10 })
console.log(firstPage.total, firstPage.data?.map(dataset => dataset.name))
```

| 参数 | 用法 |
|---|---|
| `baseURL` | RAGFlow 服务根地址，例如 `http://127.0.0.1:9380`。可带反向代理路径前缀。SDK 自动追加 `/api/v1`，拒绝地址中的凭据、查询参数、片段和 HTTP 重定向 |
| `accessToken` | 原生 API Key，或每次请求返回该密钥的同步或异步函数。SDK 添加 `Authorization: Bearer` 前缀。密钥仅保存在可信服务端 |
| `timeoutMs` | 默认 60,000 毫秒，覆盖获取凭据、发送请求和读取响应正文。长任务可提高至 2,147,483,647 毫秒，设为 0 关闭 SDK 计时器 |
| `maxResponseBytes` | 默认 16 MiB，限制需要缓冲的响应正文。可传非负安全整数，0 关闭限制。下载和 SSE 流按流读取 |

可在最后一个选项参数传入 `{ signal: controller.signal }` 取消请求。列表省略查询条件时传入 `undefined` 占位。客户端取消或超时后，服务端可能仍在执行，重试写操作前先核对实际状态。

### 同一 Docker 主机上的跨项目访问

本仓库的 Compose 配置将 `server` 接入 `nomix_ragflow_gateway` 网络，并设置 DNS 别名 `nomix-ragflow`。先启动 RAGFlow，再把调用方容器加入该外部网络，保留调用方原有网络。

```yaml
services:
  api:
    networks:
      default:
      ragflow:

networks:
  ragflow:
    external: true
    name: nomix_ragflow_gateway
```

调用方使用 `http://nomix-ragflow:9380`。若 RAGFlow 设置了 `RAGFLOW_GATEWAY_NETWORK`，将示例的网络名改为相同值。别名仅在该网络内有效。只有可信容器应接入，因为网络成员可以访问应用容器监听的其他端口。移除 RAGFlow 网络前先断开外部容器。

## 数据集、文档和检索

普通 JSON 请求返回 `RagFlowResult<T>`，保留原生的 `code`、`data`、`message` 和 `total`。部分成功响应省略 `data`。列表按请求分页，各接口的总数字段位置见下表。支持 `type: 'filter'` 的列表传入该参数时，`data` 返回 `{ total, filter }`。

| 模块 | 方法与返回值 |
|---|---|
| `datasets` | `list` 返回数组，总数在顶层 `total`。支持 `get`、`create`、`update`、`delete`、`getMetadataConfig` 和 `updateMetadataConfig` |
| `documents` | `list`、`get` 返回 `data.docs`、`data.total` 和 `data.has_active_tasks`。`get` 按 ID 过滤列表，读取文件用 `download`。还支持 `upload`、`createEmpty`、`uploadWeb`、`update`、`delete`、`startParse` 和 `stopParse` |
| `chunks` | `list` 返回 `{ total, chunks, doc }`。`get` 读取单个分块。`create` 和 `update` 异步处理，返回 `status: 'processing'`，创建还返回 `chunk`。`delete` 返回 `deleted_count` |
| `retrieval` | `search` 接收原生检索参数，返回匹配的分块及文档聚合信息 |
| `pageIndex` | `getStructure(datasetId, documentId, { keywords })` 返回结构图模板和实体计数，可省略关键词 |
| `templateGroups` | 编译模板组支持 `list`、`get`、`create`、`update` 和 `delete`。列表返回 `{ groups, total }` |

创建数据集时，内置解析器使用 `{ parse_type: 1, parser_id: 'general' }`。自定义流程使用 `parse_type: 2`、`pipeline_id` 和 `pipeline_version_id`。修改组件配置时，使用服务端实际返回的组件名称，例如 `Tokenizer:...`。服务端可能忽略未知组件，需核对返回的 `parser_config`。

### 上传和解析

```ts
async function uploadText(datasetId: string, content: string) {
  const uploaded = await client.documents.upload(datasetId, [
    { displayName: 'notes.txt', body: new Blob([content], { type: 'text/plain' }) },
  ])
  const document = uploaded.data?.[0]
  if (!document) throw new Error('上传未返回文档')
  const parsed = await client.documents.startParse(datasetId, [document.id])
  return { documentId: document.id, accepted: parsed.data?.success_count }
}

async function readProgress(datasetId: string, documentId: string) {
  const result = await client.documents.get(datasetId, documentId)
  return result.data?.docs.find(doc => doc.id === documentId)?.ingestion_status
}
```

上传使用 multipart 的 `file` 字段，可传多个 `Blob`。可选参数包含 `parent_path`、表格解析配置 `parser_config` 和 `return_raw_files`。启用 `return_raw_files: true` 后返回原始文件字段，如 `kb_id` 和 `chunk_num`。`download` 返回 `Response`，调用方应消费或取消正文。

重新解析可能清除已有解析和索引结果。`startParse` 和 `stopParse` 的 `success_count` 表示受理数量。按文档检查 `ingestion_status`，完成后再核对分块及索引是否可检索。停止全部任务需要显式传入 `{ cancel_all: true }`，可用 `run_statuses` 限定状态。

### 在指定文档中检索

```ts
async function searchDocument(datasetId: string, documentId: string, question: string) {
  const result = await client.retrieval.search({
    dataset_ids: [datasetId],
    document_ids: [documentId],
    question,
    page: 1,
    page_size: 10,
    include_knowledge_compilation: false,
  })
  return result.data?.chunks ?? []
}
```

调用方选择可访问的数据集、文档和编译产物范围。省略文档条件或传入空列表可能扩大检索范围。需要编译产物时显式指定 `include_knowledge_compilation` 和 `knowledge_compilation_scope`，后者可选 `document`、`dataset` 或 `all`。元数据过滤使用 `metadata_condition`，例如 `{ logic: 'and', conditions: [{ name: 'category', comparison_operator: 'is', value: 'policy' }] }`。

## Chat、Agent 和会话

`chats` 和 `agents` 都支持 `list`、`get`、`create`、`update` 和 `delete`。Chat 列表返回 `{ chats, total }`，Agent 列表返回 `{ canvas, total }`。创建 Chat 传 `name`，创建 Agent 传 `title` 和对象形式的 `dsl`。

`sessions` 通过 `{ kind, ownerId }` 选择 Chat 或 Agent。支持 `list`、`get`、`create`、`delete` 和 `invoke`。`updateChat` 仅更新 Chat 会话。创建时身份来自认证上下文，Chat 支持 `name`，Agent 还支持 `source`、`agent_version_id`。会话详情可请求 `include_reference` 和 `include_prompt`，Agent 另支持 `include_dsl`。Agent 列表返回内容取决于当前账号权限，可能只有会话摘要。

```ts
async function askChat(chatId: string, question: string) {
  const target = { kind: 'chat', ownerId: chatId } as const
  const session = await client.sessions.create(target, { name: '问答' })
  if (!session.data) throw new Error('创建会话未返回数据')
  const reply = await client.sessions.invoke(target, { session_id: session.data.id, question })
  return reply.data?.answer
}

async function askAgent(agentId: string, question: string) {
  const target = { kind: 'agent', ownerId: agentId } as const
  const reply = await client.sessions.invoke(target, { question, 'openai-compatible': true })
  return reply.choices[0]?.message.content
}

async function streamChat(chatId: string, question: string, signal: AbortSignal) {
  const target = { kind: 'chat', ownerId: chatId } as const
  const response = await client.sessions.invoke(target, { question, stream: true }, { signal })
  return response.body
}
```

默认调用为非流式。普通 Agent 响应可能只含 `session_id`，也可能包含 `event` 和事件数据。服务端可能将执行错误转换成普通消息，调用方应核对实际执行结果。Agent 的 OpenAI 兼容模式直接返回含 `choices` 的对象。Chat 和 Agent 传 `stream: true` 时返回原始 SSE `Response`，调用方负责解析事件、处理流内错误并在结束时释放正文。

## 记忆库和消息

`memories` 支持 `list`、`getConfig`、`create`、`update` 和 `delete`。创建时提供 `name`、`memory_type` 数组、`embd_id` 和 `llm_id`。列表返回 `{ memory_list, total_count }`。

`memoryMessages.create` 接受 `memory_id` 字符串、逗号分隔字符串或字符串数组。使用 API Key 写入时提供 `user_id`，另传 `agent_id`、`session_id`、`user_input` 和 `agent_response`。多库写入失败时部分任务可能已入队，重试前逐库核对。

| 读取方法 | 过滤范围 |
|---|---|
| `list(memoryId, query)` | 分页、`keywords` 和 `agent_id`。从 `data.messages.message_list` 取记录，从 `data.messages.total_count` 取总数 |
| `recent(query)` | 必填 `memory_id`，可按 `agent_id`、`session_id`、`limit` 过滤。可能含停用消息 |
| `search(query)` | 支持 `memory_id`、`user_id`、`agent_id`、`session_id`、`query`、`top_n`、`similarity_threshold` 和 `keywords_similarity_weight`。v1.1.0 省略记忆库 ID 时返回空列表 |

在共享记忆库内按业务用户查找消息，使用 `search` 并传 `user_id` 和 `memory_id`。`get`、`setStatus` 和 `delete` 接收记忆库 ID 与十进制消息 ID 字符串。消息记录中的数字 `message_id`、`source_id` 以字符串返回。保留原值，避免转换成 JavaScript 数字。若上游已舍入，SDK 无法恢复原始 ID。

## 删除和错误处理

数据集、文档、分块删除支持非空 ID 数组。批量删除按原顺序提交 ID，重复项交由服务端处理。**传入 `{ delete_all: true }` 会请求删除当前范围内的全部资源。** `chats.batchDelete` 和 `sessions.delete` 使用显式 ID 数组。批量请求即使返回 `code: 0` 也可能部分成功，需检查原生结果。

- 数据集删除检查 `data.deleted` 或 `data.success_count` 和 `data.errors`。文档和分块分别检查 `data.deleted` 和 `data.deleted_count`。
- Chat 批量删除及 Chat 会话部分删除检查 `data.errors`。Agent 会话检查 `data.Data?.errors` 和 `data.Message`，注意字段大小写。
- HTTP 请求失败或原生业务码非零时，SDK 抛出 `RagFlowApiError`。可读取 `status`、`code`，部分上传成功时还可读取 `uploadedDocumentIds`。`details` 保存可用的原生错误响应，可能含敏感信息，避免直接记录或向用户展示。SDK 不自动重试。

```ts
async function readDataset(id: string) {
  try {
    return (await client.datasets.get(id)).data
  } catch (error) {
    if (error instanceof RagFlowApiError) console.error(error.status, error.code)
    throw error
  }
}
```

## 验证

在源码目录 `integrations/nomix-harness` 安装依赖后运行以下命令。

```sh
npm run typecheck
npm test -- tests/native-client.spec.ts tests/knowledge-native.spec.ts tests/session-client.spec.ts
```

这些测试使用本地 HTTP 测试服务和模拟响应，覆盖请求编码、返回结构、流式响应、错误及取消。

真实服务测试使用 `scripts/test-ragflow.mjs`。准备一次性、可注册用户的本机 RAGFlow v1.1.0 实例，为新租户配置可用的嵌入模型。以 PowerShell 为例，将地址和模型名替换为实际配置。

```powershell
$env:NOMIX_TEST_RAGFLOW_URL = 'http://127.0.0.1:9380'
$env:NOMIX_TEST_EMBEDDING = '已配置的嵌入模型名'
npm run test:ragflow
```

脚本先构建 SDK，再检查服务版本，创建测试账号和 API Key，执行 Agent 会话、自定义流程、文档上传和解析、向量检索、分块更新、Chat 会话和记忆消息操作。脚本会写入数据，运行后按测试环境的管理方式销毁隔离实例。

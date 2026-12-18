# Nomix RAGFlow

1.2.0 版的服务端 SDK 和 Nomix Harness 0.2.12 插件共用一套 RAGFlow v1.1.0 开源版客户端。执行 `npm install @nomix-ai/nomix-ragflow@1.2.0` 安装 SDK。

## 服务端使用

只使用 SDK 时无需安装 Harness。服务地址填写 RAGFlow 服务根路径，SDK 会追加 `/api/v1`。API Key 保存在服务端。

```ts
import { RagFlowBusinessClient } from '@nomix-ai/nomix-ragflow'

const client = new RagFlowBusinessClient({
  baseURL: 'http://127.0.0.1:9380',
  accessToken: () => process.env.RAGFLOW_API_KEY!,
})
const result = await client.datasets.list({ page: 1, page_size: 10 })
console.log(result.data?.map(dataset => dataset.name))
```

[SDK 接入指南](contracts/SERVER-SDK.md) 包含上传、解析、检索、会话、记忆、流式调用及错误处理示例。业务端根据原生返回值判断处理结果。异步任务受理后需要继续查询处理状态。

## Harness 插件

执行 `npm pack @nomix-ai/nomix-ragflow@1.2.0` 下载安装包，再使用 `nomix plugin --profile <profile> add <tarball>` 安装。组合包默认禁用。在 Harness 凭据服务中配置 RAGFlow API Key，使用配置补丁启用插件。将示例中的服务地址、凭据引用和 Agent 预设名替换为实际值。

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

插件通过 Cordis 注册当前 Agent 可见的工具，使用 Harness 的凭据服务、工具执行与权限流程、附件服务和 spill 存储。工具在宿主进程内调用 SDK，无需额外部署知识服务。Harness 的 Typert API Gateway 负责远程客户端到宿主的调用，本插件不新增 Remote 方法。

所有请求使用该配置的 API Key。仅向允许使用这一权限范围的 Agent 开放工具。写入和删除操作由宿主执行审批策略。避免在未加密的公共网络上传递凭据。

| 工具集 | 新增能力 |
|---|---|
| `read` | 列出和读取数据集、文档、分块，下载文件，查询结构图，检索 |
| `write` | 包含 read，支持列出会话附件、上传、更新文档、启动和停止解析、创建和更新分块 |
| `admin` | 包含 write，支持创建和更新数据集、删除指定数据集、文档或分块 |

工具参数直接使用原生字段。例如向 `knowledge_search` 提交 `{"dataset_ids":["数据集ID"],"question":"问题"}`。检索范围和参数由调用方指定。先用 `knowledge_attachment_list` 查看当前会话里的用户文件，再向 `knowledge_document_upload` 提交 `dataset_id`、`attachment_id` 和附件原始文件名 `name`。其中 `attachment_id` 取自列表里的 `attachmentId`。插件不接受任意文件路径。下载工具将文件保存为 Harness 附件。结构化结果超过 `inlineResultMaxBytes` 时，工具返回当前会话的 spill 定位信息。

## 验证

`npm run verify` 验证类型、测试、打包、独立 SDK 安装、Harness CLI 安装与卸载，HTTP 服务使用本机测试替身。以下两项实测需要可销毁、允许注册的本机 RAGFlow 实例和已配置的嵌入模型，会创建临时账号、密钥和测试数据。结束后清理测试实例。

```powershell
$env:NOMIX_TEST_RAGFLOW_URL = 'http://127.0.0.1:19486'
$env:NOMIX_TEST_EMBEDDING = 'BAAI/bge-small-en-v1.5@Builtin'
npm run test:ragflow
npm run test:e2e
```

端到端脚本通过真实 CLI 启动独立 profile，在 Agent 会话内直接执行工具并核对附件、文档解析和向量检索结果，无需调用语言模型。

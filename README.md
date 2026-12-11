# dsh-plugin-in：按需深入了解 DSH 插件

面向 DSH `0.2.3-alpha.4` 的 Desktop 和 Web 界面。正常使用时不加系统提示词、不注册模型工具。发现或安装只留定位线索；明确要求研读才启动模型。

## 用法

- 输入 `/plugin-in 【深入了解插件】 包名`，也可简写为 `/plugin-in 包名`，或传 GitHub 仓库 URL。同名线索不唯一时请用仓库 URL。无需先安装目标插件。
- 研读在当前工作区新开独立对话，找不到工作区时使用当前目录。不复制旧对话或其模型历史；标题、报告和后续交流都属于新对话。Host 提交一条研读任务，Web 界面切换到该对话；提交成功不代表研读已经完成。
- 搜索 DSH 插件时，若 `web_search` 返回结构化来源，Host 只登记其中的 GitHub 仓库，不要求开启资料网。资料网当前草稿查阅结果和插件管理器的成功安装事件也可提供线索；都不会自动研读。DSH 插件市场的搜索结果没有公开事件；无法观察的搜索（如浏览器搜索）请直接传包名或 URL。普通中文消息不被拦截，需使用斜杠命令。

## DSH 架构接点

| 插件或层 | 交互 |
|---|---|
| Profile → Bundle → Patch | `plugin-in` 宿主行加载 Host 入口；Web 加载 Client 入口。没有增改任何 Agent Preset。 |
| `@deepseek-ai/dsh-tools`、`dsh-research`、`@deepseek-ai/dsh-plugin-manager` | Host 分别监听 `tools/result`、`research/candidate`、`plugin-manager/operation`。`tools/result` 只接纳明确检索 DSH 插件的查询批次，不留查询文本或正文；候选按 Agent 隔离，单个 Agent 的候选与全局安装记录各自最多 32 条。只在明确研读时读取已安装清单；实际版本优先于历史安装事件。同名候选不会替代已安装包。 |
| `@deepseek-ai/dsh-commands`、`@deepseek-ai/dsh-client-ui-commands` | `/plugin-in` 不进入原会话模型请求，只签发短期一次性回执；仅提交命令的 Web 客户端收到 `command/executed`。 |
| DSH Web HTTP carrier、`@deepseek-ai/dsh-api-session-controller`、`@deepseek-ai/dsh-client-ui-workspace` | Client 以同源 POST 提交一次性回执，Host 仍要求 DSH 认证的 owner；只拒绝明确不是同源的 Fetch Metadata，不把 Desktop 缺少该字段当作未授权。Host 用 `sessionController.create` 新建、再用 `prompt` 送入任务；Client 用 `uiWorkspace.openSession` 导航。不调用 `fork`。 |

## 从第一次模型请求拆分 Token

- **普通会话和被动登记**：本插件无模型输入或输出增量，不发起额外模型请求；搜索本身如果使用了模型，属于发起搜索的工作流。
- **研读新会话**：在默认预设原有成本之上，第一条请求新增一条短研读任务。之后读源码的工具参数和报告计入输出，源码工具结果及后续重带历史计入输入，缓存按提供方字段另列。回执、候选表、鉴权、导航是宿主或 Client 行为，不进入模型。
- **目标插件成本**：报告须按准确版本，列出源码入口和实有交互边，并单列目标插件在首次及后续模型请求中的新增提示词、工具定义、参数、工具结果、历史和辅助模型调用。不把研读过程花的 Token 算成目标插件的日常成本；未做相同模型与预设的开关对照时，只报静态归因，不冒充实测。

研读是只读工作流指令，不是权限沙箱。本插件不安装、启用或运行目标插件。用 `node --test` 可运行本地测试。

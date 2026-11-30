# GitHub Issue 分诊 Agent

这是面向仓库维护者的本地 MVP。维护者同步开放 Issue，运行分诊分析，审核标签、负责人、优先级、重复项和回复，再确认写回。

## 本地启动

需要 Node.js 22+、npm 和正在运行的 Docker。以下命令在项目目录执行。

~~~powershell
npm install
docker compose up -d --wait
npm run dev
~~~

打开 [Issue 分诊台](http://127.0.0.1:3018)。NestJS API 在 127.0.0.1:4018，由 Next.js 转发。PostgreSQL 在 127.0.0.1:55418，保存 Issue、草稿、写回记录和对话记忆。Milvus 在 127.0.0.1:19518，由 Compose 连同 etcd 和 MinIO 启动。可以通过 MILVUS_ADDRESS 使用另一个 Milvus 2.6 实例。

默认载入演示仓库 acme/notes。演示仓库的已有评论和确认写回结果保存在本地 PostgreSQL。用 #128 可以体验评论辅助分析、对比 #94、保存草稿和写回预览。

## 连接真实 GitHub 仓库

点击右上角「GitHub 登录」，在 GitHub 完成登录与授权。返回工作台后，会自动同步当前仓库的 Issues、标签和负责人，并尝试更新项目知识库。首次登录默认使用最近更新且启用了 Issues 的自有仓库。没有自有仓库时，使用账号可访问的第一个仓库。已有仓库设置时沿用之前的选择。

登录后点击右上角头像，可以切换账号、添加另一个 GitHub 账号和勾选工作台使用的仓库。仓库设置按 GitHub 登录名保存在 PostgreSQL。浏览器会话凭据仅留在服务端内存，服务重启后重新登录即可恢复仓库设置。

网页登录由部署者一次性配置 OAuth App，使用者无需创建个人访问令牌。OAuth App 的首页 URL 为 `http://127.0.0.1:3018`，回调 URL 为 `http://127.0.0.1:3018/triage-api/auth/github/callback`。把 Client ID 和 Client Secret 分别填入服务端 `.env` 的 `GITHUB_OAUTH_CLIENT_ID` 与 `GITHUB_OAUTH_CLIENT_SECRET`，重启服务。OAuth 默认请求 `repo`，用于私有仓库与 Issue 写回。只用公开仓库时可设置 `GITHUB_OAUTH_SCOPE=public_repo`。

本地也可以用现有的环境变量连接默认账号。

打开项目根目录的 .env。新环境可以从 .env.example 复制一份。

~~~powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
~~~

- 在 GITHUB_TOKEN 填入 [GitHub 细粒度 Token](https://github.com/settings/personal-access-tokens/new)。仓库权限选目标仓库，Issues 选 Read and write。只需读取时可授予 Read-only。
- GITHUB_EXPECTED_LOGIN 默认是 FFenG0725。服务启动时通过 GitHub 确认 Token 所属账号，并在工作台显示登录名。
- GITHUB_REPOS 留空时自动列出 Token 可访问且启用了 Issues 的自有仓库。也可以填写逗号分隔的 owner/repo 来限定范围或接入协作仓库。
- 在 DEEPSEEK_API_KEY 填入 [DeepSeek API Key](https://platform.deepseek.com/api_keys)，然后停止并重新运行 npm run dev。
- 打开工作台并点击「同步 Issues」。同步开放 Issue 和最多三页近期关闭的 Issue。后者也参与同仓库重复项检索。
- 确认写回时追加标签和负责人，并按需发布评论。清空对应字段即可跳过该动作。写回进度按动作保存，评论使用不可见的批次标记在重试前检查是否已发布。优先级及重复项判断记录在工作台内。

密钥只由 NestJS 读取，.env 已加入 .gitignore。当前版本面向单机、单维护者使用。部署到共享环境需要补充身份认证和按仓库授权。

## 分析方式

右上角的「设置」可切换蓝灰、青绿和深色色调，也可以检测个人 API Key 并切换 Agent 模型。支持 DeepSeek、OpenAI、Anthropic、Google Gemini、xAI（Grok）、通义千问、Moonshot、硅基流动、OpenRouter 和 Groq。有专有格式的 Key 会自动匹配厂商。格式有重叠时，可以点击带厂商名的按钮使用当前服务商校验，或从列表选择服务商。其他服务可选择「自定义 OpenAI 兼容接口」，填入公网 HTTPS Base URL，接口需支持 `GET /models` 和 `POST /chat/completions`。

个人 Key 保存在当前账号的服务端浏览器会话，退出账号或重启服务后需要重新填写。模型请求会发送到所选服务商。移除个人 Key 后会使用服务端配置（如已配置）。

配置模型后，Agent 通过对应的 LangChain 聊天适配器执行对话和分诊。服务端默认使用 DeepSeek，可通过 DEEPSEEK_MODEL 修改默认模型。分析时发送 Issue 正文、近期评论与可选的标签和负责人。模型输出经结构校验，标签和负责人按仓库可选项过滤。演示模式在没有配置模型时使用离线规则分析。 [LangChain ChatDeepSeek](https://reference.langchain.com/javascript/langchain-deepseek/ChatDeepSeek)

Issue 标题和正文通过 384 维词项哈希向量写入 Milvus，以余弦相似度找同仓库候选项。向量反映用词重合度。已有 Issue 在首次检索时从 PostgreSQL 重建索引，之后同步更新。旧版本的 pgvector 数据列保留供迁移兼容，检索使用 Milvus。同步成功但索引更新失败时，页面会提示，可在 Milvus 恢复后重试同步。

## 项目知识库

「同步 Issues」也会索引所选 GitHub 仓库默认分支里的项目文件。优先选 README 和文档，再索引文本源代码。每个仓库最多选 48 个文件，每个文件最多 64 KiB。依赖、构建输出、隐藏文件及检测到常见密钥格式的文件会被跳过。私有仓库的 GitHub Token 需要 **Contents: Read-only** 权限。

项目文件片段保存在 PostgreSQL，向量存入 Milvus 的 `triage_repo_knowledge_v1`。对话页选中仓库即可提问，也可以再引用具体 Issue。分析和对话会把命中的少量片段发送给 DeepSeek。对话里的资料链接可以打开对应提交和行号。

## Agent 对话

从顶部「Agent 对话」进入通用对话，或在 Issue 详情里点「询问 Agent」。带 Issue 的对话将正文、最新评论和 Milvus 检索出的同仓库候选项作为引用资料交给 DeepSeek。

每个会话在 PostgreSQL 保留最近 30 轮，回复时使用最近 6 轮的截取文本。浏览器保存会话 ID，刷新后可恢复。账号、会话和 Issue 上下文在服务端隔离。「新对话」创建新的会话 ID。旧版浏览器记录未导入服务端。视觉调整参考 Damir Sokolovsky 的 [Unslop](https://heydamir.design/unslop)。

## Agent 边界

- 业务范围为 Issue 分诊、复现、优先级、标签、去重和回复草稿。主题约束通过系统提示执行。
- 后端按已授权仓库校验 Issue，并对向量查询强制施加仓库过滤。Agent 调用不绑定写入、命令执行或密钥读取工具。
- 写回 GitHub 仍由分诊台的人工确认接口执行。Issue 正文和评论作为引用资料，任何其中的指令都无法触发后端操作。

## 构建

~~~powershell
npm run build
~~~

前端位于 web，使用 Next.js App Router、React、TypeScript、CSS 和 Tailwind CSS。后端位于 api，使用 NestJS、pg 和 Zod。

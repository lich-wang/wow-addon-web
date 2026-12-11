# Agent 协作与研发交付规范 (Agent.md)

本文档定义了本仓库（`wow-addon-web`）中 AI Agent 与开发者的协作规范、分支管理策略、Issue 关联要求及代码自审与 CI 门禁合入流程。所有参与本项目的 Agent 和开发者必须严格遵守本规范。

---

## 目录
- [一、核心准则](#一核心准则)
- [二、分支管理规范](#二分支管理规范)
- [三、Issue 关联规范](#三issue-关联规范)
- [四、代码自审与可选 AI 审查规范](#四代码自审与可选-ai-审查规范)
- [五、标准研发流程 (端到端)](#五标准研发流程-端到端)
- [六、质量门禁与 CI/CD 机制](#六质量门禁与-cicd-机制)
- [七、CI 检查与常见问题排查](#七ci-检查与常见问题排查)
- [八、PR 提交、审核跟踪与合并标准流程](#八pr-提交审核跟踪与合并标准流程)
- [九、桌面端与本地助手安装链路硬性约束](#九桌面端与本地助手安装链路硬性约束)

---

## 一、核心准则

1. **零直接推送**：严禁直接向 `main` 分支推送或提交代码，所有代码必须通过 Pull Request (PR) 合入。
2. **Issue 驱动**：每个 PR 必须明确关联一个已存在的真实 GitHub Issue，杜绝无据可依的代码改动。
3. **自审与 CI 门禁闭环**：Agent 须在提交 PR 前后对全部改动完成逐行自审（包括逻辑正确性、边界条件、安全隐患与规范一致性），确保全部本地校验与 GitHub Actions CI 检查通过，且所有代码讨论线程（Conversations）标记为 Resolved（无未解除的 `CHANGES_REQUESTED`）后，即可自动执行合并。
4. **自测通过**：在提交 PR 前，本地必须通过构建与代码规范检查（`npm run lint` & `npm run build`）。
5. **严禁绕过门禁**：严禁任何人或 Agent 通过修改分支保护设置、临时剔除 Required Checks 等手段强行合入未通过检查的代码。

---

## 二、分支管理规范

### 1. 分支保护机制
- **本地拦截**：通过 `.githooks/pre-push` 钩子，阻止直接执行 `git push origin main`。
- **本地钩子启用步骤**：
  1. 新克隆项目后运行 `npm install`（会自动触发 `package.json` 中的 `prepare` 脚本设置 `core.hooksPath` 为 `.githooks`）。
  2. 或手动执行启用命令：
     ```bash
     git config core.hooksPath .githooks
     ```
  3. 执行如下命令验证配置是否生效（需确保实际值为 `.githooks`；若当前配置为其他路径，请调整为 `.githooks` 或将本仓库钩子整合进去）：
     ```bash
     [ "$(git config --get core.hooksPath)" = ".githooks" ] && echo "✅ Hooks path is .githooks" || git config core.hooksPath .githooks
     ```
- **远程分支保护**：GitHub `main` 分支开启了严格分支保护规则（包括管理员），仅允许通过符合门禁要求的 PR 方式合入。

### 2. 分支命名规则
所有改动需从最新的 `main` 分支拉取独立分支，命名规范如下：
- 特性开发：`feat/<feature-name>`，例如 `feat/addon-auto-update`
- 缺陷修复：`fix/<bug-name>`，例如 `fix/parse-toc-encoding`
- 文档更新：`docs/<doc-name>`，例如 `docs/update-agent-guide`
- 重构优化：`refactor/<component>`，例如 `refactor/locale-loader`
- 基础设施/配置：`chore/<task-name>`，例如 `chore/update-dependencies`

---

## 三、Issue 关联规范

为保证代码改动的可追溯性，PR 与 Issue 之间必须建立强关联。

### 1. 关联语法
在提交 PR 时，**必须在 PR 描述（Description）** 中包含以下 GitHub 识别的关联关键字及 Issue 编号，或在页面侧边栏手动关联（**请勿仅写在 PR 标题中，GitHub 标题不会触发 Issue 关联与自动关闭**）：
- `Fixes #<Issue编号>`（如 `Fixes #42`）
- `Closes #<Issue编号>`（如 `Closes #42`）
- `Resolves #<Issue编号>`（如 `Resolves #42`）
- 或在 GitHub PR 页面右侧栏的 **Development** 部分手动点击并链接对应的 Issue。

### 2. 自动化门禁校验
仓库配置了 GitHub Actions 工作流 `.github/workflows/pr-check.yml`：
- 在 PR 打开、编辑、重新打开或推送代码时触发。
- 优先通过 GitHub GraphQL API 查询 `closingIssuesReferences` 获取真实关联的 Issue。
- 若 GraphQL 未能获取，工作流将对 PR 描述进行正则匹配，并通过 GitHub REST API 验证所引用的 Issue 真实存在。
- **若未检测到有效关联的 Issue，CI 校验直接失败**，阻断合并按钮。

> [!NOTE]
> 门禁检查通过仅代表满足语法与关联规则，合并前请评审人员再次确认关联的 Issue 与本改动实际对应。

---

## 四、代码自审与可选 AI 审查规范

本仓库默认采用 **Agent 严格自审 + GitHub Actions 自动化检查** 作为合入门禁；CodeRabbit AI 仅保留为可选手动辅助工具，不再作为阻塞合入的必需条件。

### 1. Agent 自审清单
在提交与合并 PR 前，Agent 必须对照以下清单完成全量自审：
- **正确性与边界条件**：覆盖空值、失败回退、缓存一致性、并发/路径安全与类型契约。
- **变更范围与可读性**：无重复逻辑、无无关改动或临时残留文件，函数职责清晰、注释说明非显而易见的意图。
- **本地验证**：前端/脚本改动通过 `npm run lint` 与 `npm run build`；涉及特定模块时同步通过 `npm run test:tocs`、`npm run test:chunks`、`npm run test:zip`、`npm run test:agent`、`npm run sim:wowf` 或 `cargo test`。

### 2. 可选 CodeRabbit AI 配置（`.coderabbit.yaml`）
仓库根目录保留 `.coderabbit.yaml`（中文评审语言 `language: "zh-CN"`）：
- `reviews.request_changes_workflow: false`：不发起阻塞合入的 `CHANGES_REQUESTED`。
- `reviews.auto_review.enabled: false`：PR 打开或推送时不再自动触发审查，避免受免费配额限流阻塞交付。
- 如开发者或 Agent 需要额外第二视角意见，可在 PR 评论区手动发送 `@coderabbitai full review`；若存在有效建议须逐条修复或说明后将对应 conversation 标记为 Resolved。

---

## 五、标准研发流程 (端到端)

对于 AI Agent 或人类开发者，执行任务的标准流程如下：

```mermaid
flowchart TD
    A["1. 确认 / 创建 GitHub Issue"] --> B["2. 拉取最新 main 分支"]
    B --> C["3. 创建特性分支 (feat/* 或 fix/*)"]
    C --> D["4. 编码修改、Agent 自审与本地自测 (npm run lint / build)"]
    D --> E["5. 提交代码并推送到远端特性分支"]
    E --> F["6. 发起 PR (描述中填写 Fixes #xxx)"]
    F --> G{"7. GitHub Actions CI 门禁检查"}
    G -->|"check-linked-issue"| H["Issue 关联校验通过 (Success)"]
    G -->|"lint / build / tests"| I["全部自动化测试通过 (Success)"]
    H --> N{"全部 Required Checks 通过 & 无未解决对话?"}
    I --> N
    N -->|Yes| O["8. Squash and Merge 自动合入 main"]
    N -->|No| P["9. 修复问题并重新 Push"]
    P --> G
```

> [!IMPORTANT]
> **合并前确认**：
> 合并前须核对 PR 最新提交（`headRefOid`）上所有 GitHub Actions 检查均已真正运行并通过（非跳过或失败），且不存在未解决的评审对话（`reviewThreads` 全部 `isResolved: true`）或未解除的 `CHANGES_REQUESTED`。

### 详细步骤命令示范

```bash
# 步骤 1：同步并切换到最新 main 分支，确认本地 hooks 路径正确设置为 .githooks
git checkout main
git pull origin main
[ "$(git config --get core.hooksPath)" = ".githooks" ] || git config core.hooksPath .githooks

# 步骤 2：创建特性分支
git checkout -b feat/add-addon-search

# 步骤 3：完成编码开发、逐行自审与本地自查
npm run lint
npm run build

# 步骤 4：提交代码
git add .
git commit -m "feat: implement addon search and filtering"

# 步骤 5：推送到远端特性分支 (禁止推送到 main)
git push origin feat/add-addon-search

# 步骤 6：在 GitHub 创建 Pull Request
# 务必在 PR Description 中包含:
# Fixes #<Issue编号>
```

---

## 六、质量门禁与 CI/CD 机制

进入 `main` 分支受多重强刚性防线保护：

| 门禁层级 | 校验项 | 校验方式 | 失败处理 |
| :--- | :--- | :--- | :--- |
| **本地防护** | 禁止 Push 到 main | `.githooks/pre-push` 钩子拦截 | 本地直接退出并提示切分支 |
| **远端第一道门禁** | PR 必须关联有效 Issue | GitHub Action (`check-linked-issue`) | CI 标红，阻断合入 |
| **远端第二道门禁** | 代码行评审意见必须完全解决 | GitHub 原生 `required_conversation_resolution: true` | 有未 Resolved 对话时硬性锁死合并按钮 |
| **远端第三道门禁** | GitHub Actions 全量质量校验 | `luacheck`、`wow-ui-simulator` (`lint` / `build` / `sim:wowf`)、`bundled-tocs`、`openmap-chunks`、`zip-splitter` (`test:zip` / `test:agent`)、`rust-bridge-check` (`cargo test`) | 任一工作流失败则禁止合入，须修复后重试 |
| **远端保护策略** | 禁止直接推送到 main 并严格执行管理员限制 | GitHub Branch Protection Rule (`enforce_admins: true`) | 远端直接拒绝直接 Push（若分支保护另勾选了其他必需检查，须一并满足） |

---

## 七、CI 检查与常见问题排查

### 1. CI 提示 "PR 未在描述中关联任何 Issue"？
- 检查 PR 描述（Description）是否含有有效的 Issue 编号（例如 `Fixes #12`）。注意：写在标题中不会生效。
- 亦可在 PR 右侧边栏的 **Development** 分组中，手动搜索并勾选对应的 Issue。修改后重新触发工作流即可通过。

### 2. 如需手动调用 CodeRabbit 辅助审查
- 若需额外触发一次 CodeRabbit 审查，可在非 Draft 状态的 PR 评论区输入 `@coderabbitai full review`。
- 若仓库当前分支保护仍保留了 CodeRabbit 必需检查或存在既有 `CHANGES_REQUESTED`，需等待审查完成或由仓库管理员在 GitHub 分支保护设置中调整 Required Status Checks。

---

## 八、PR 提交、审核跟踪与合并标准流程

所有代码或配置改动均应通过 PR 合入 `main`，默认执行以下闭环流程（使用 `gh` CLI）：

1. **确认/创建关联 Issue**：
   - 若暂无对应 Issue，先执行 `gh issue create --title "<标题>" --body "<说明>"` 获取 Issue 编号。
2. **切分支与本地自审验证**：
   - 从最新 `main` 切出工作分支（如 `fix/<topic>` 或 `feat/<topic>`），禁止直接向 `main` 提交或推送。
   - 提交前完成逐行自审并执行本地校验（前端改动运行 `npm run lint && npm run build`，涉及特定模块时运行对应 `test:*` / `sim:wowf` / `cargo test`）。
3. **推送分支并创建 PR**：
   - 推送分支并执行 `gh pr create`，**必须在 PR 描述（Description）中包含 `Fixes #<Issue编号>`**（写在标题中无效），以通过 `检查是否关联 Issue` 门禁。
4. **持续跟踪 CI 检查与评审状态**：
   - 开始检查前先记录当前 PR 的 head SHA（`gh pr view <PR编号> --json headRefOid -q .headRefOid`）。
   - 使用 `gh pr checks <PR编号> --watch --interval 5` 跟踪全部 GitHub Actions CI 检查直至全部通过。
   - 检查全部通过后，确认不存在未解决的行内评审对话（可通过 GitHub GraphQL 查询 `reviewThreads.isResolved`）且无未解除的 `CHANGES_REQUESTED`，同时重新读取当前 PR head SHA 并确认仍与检查前记录的 SHA 一致（若不一致说明有新提交，不得合并，须基于新 SHA 重新检查）；仅在一致时使用该 SHA 执行合并。
   - 若存在失败项或评审意见，使用 `gh pr view <PR编号> --json state,mergeStateStatus,reviewDecision,comments,reviews` 或 `gh run view <RUN_ID> --log-failed` 查看详情，修复并解决对应对话后重新推送验证。
5. **合并与部署确认**：
   - 所有检查通过且评审无阻塞后，执行 `gh pr merge <PR编号> --squash --delete-branch --match-head-commit <已检查的SHA>` 完成合并并清理远程分支，确保合并的是已通过检查的提交。
   - 切回本地主干并同步：`git checkout main && git pull`。
   - 涉及网页或静态资源发布时，先获取 PR 的合并提交 SHA（`gh pr view <PR编号> --json mergeCommit -q .mergeCommit.oid`），再按该 SHA 筛选部署记录：`gh run list --workflow=deploy.yml --commit <MERGE_SHA>`，确认对应本次合并的 `Build & Deploy to Cloudflare Pages` 运行状态：
     - 若状态为 `queued`、`in_progress` 或 `waiting`，执行 `gh run watch <RUN_ID> --exit-status` 等待运行结束。
     - 仅当运行结论为 `success` 时，判定部署完成。
     - 若结论为 `failure`、`cancelled` 或 `timed_out`，执行 `gh run view <RUN_ID> --log-failed` 查看失败日志并报告，不得判定部署完成。
     - 若暂未查询到对应运行，等待片刻后重新查询；仍无结果时向操作者报告，不得判定部署完成。

---

## 九、桌面端与本地助手安装链路硬性约束

为避免桌面客户端更新 OpenMap 等大体积插件时再次出现 `无法连接到本地助手 (127.0.0.1:24642)` 或跨站安全退化，所有涉及安装链路、Tauri IPC 与本地 HTTP Bridge 的改动必须遵守以下约束：

1. **桌面端不得经过 `127.0.0.1:24642` 安装插件**：
   - 桌面端（`isTauriEnv() === true`）安装插件时，一律直接走原生 Tauri IPC，严禁请求 `http://127.0.0.1:24642`（从而从根源上消除本地环回/PNA 拦截以及 HTTP 与 IPC 并发写同一目录的可能）：
     - 若 `ping` 返回 `supportsRawInstallZip: true`，需先通过 `probe_raw_ipc` 确认当前 WebView 实际支持二进制 Raw IPC，支持则走 `install_zip_raw`；若被降级为 `postMessage` 传输，自动切换至 `installZipViaTauriJsonIpc`。
     - 兼容已发布旧版桌面端时，直接通过 `installZipViaTauriJsonIpc` 零重压缩拆批走 `invoke('install_zip')`（所有 4 MiB / 32 MiB 边界均按重建后的子 ZIP 批次总字节数计算，含压缩数据、LFH、CD 与 EOCD：正常多条目批次严格 `<= 4 MiB`，所有 `*.toc` 置于最后一批；因不重压缩，单条目重建批次体积处于 `(4 MiB, 32 MiB]` 区间时会单独隔离成单条目批次并输出告警，超过 `32 MiB` 硬上限的单条目重建批次直接拒绝）。
   - 纯浏览器模式继续通过本地 HTTP Bridge（`127.0.0.1:24642`）分批上传。
2. **本地 HTTP Bridge 严格 Origin 白名单与 PNA 预检**：
   - `src-tauri/src/bridge.rs` 与 `agent/src/main.rs` 启用 `.allow_private_network(true)` 时，必须同时在路由外层强制校验 `Origin` 白名单（仅放行 `https://wow.lich.tech`、`https://wow-addon-web.pages.dev`、`https://<subdomain>.wow-addon-web.pages.dev`、`tauri://localhost`、`http(s)://tauri.localhost` 及 `http://localhost[:port]` / `http://127.0.0.1[:port]`），禁止对任意来源放开写接口或返回 PNA 放行头。
3. **必备自动化测试门禁**：
   - 修改 `src/services/agentService.ts`、`src/services/zipSplitter.ts`、`src-tauri/` 或 `agent/` 后，必须同步维护并全量通过 `npm run test:zip`、`npm run test:agent` 以及 PR CI 中的 `rust-bridge-check`（`cargo test`）。



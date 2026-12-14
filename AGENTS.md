# AGENTS.md

Guidance for AI agents (and humans) working in **@junerver/dsh-telegram**.
Read this before changing code or releasing. Keep it short and factual.

---

## 发布流程（最重要，别搞错）

> **绝对不要在本机执行 `npm publish` / `npm version` 之后手动发布。**
> 本仓库使用 **npm Trusted Publishing（OIDC + GitHub Actions）** 发布，发布权在 CI，不在本地。

正确流程（全部通过 git，不直接跑 npm 发布）：

1. 改版本号：
   - `package.json` 的 `version`
   - `package-lock.json`（跑 `npm install --package-lock-only` 或 `npm version <x.y.z> --no-git-tag-version` 同步）
   - `src/index.ts` 的 `export const version`（有测试断言必须与 package.json 一致）
   - `CHANGELOG.md` 顶部加条目
2. `npm run build` + 跑测试（`node --test test/*.test.mjs`），确认无新增失败。
3. 提交并推到 `main`：
   ```sh
   git add -A && git commit -m "release: x.y.z ..."
   git push origin main
   ```
4. **打 tag 触发发布**（tag 必须等于 package.json 版本，`v` 前缀）：
   ```sh
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```
5. 观察 GitHub Actions：`gh run list --workflow=publish.yml` / `gh run watch <id> --exit-status`。
   - `.github/workflows/publish.yml` 会：校验 tag==版本 → npm ci → build → 冒烟 → `npm publish --provenance --access public`（OIDC 自动交换凭据）。
6. 验证发布：`npm view @junerver/dsh-telegram version` / 直连 `https://registry.npmjs.org/@junerver/dsh-telegram`。
   - npm 有传播延迟（日志会写 "may take a few minutes"），查不到时先等 1-3 分钟再查；**不要**因为本地查不到就重发。

**为什么不能本地 `npm publish`：**
- 会要求账号 2FA OTP（`EOTP`），且不符合本仓库的可信发布策略；
- CI 里有 `id-token: write` + provenance，本地发布拿不到 provenance 且可能绕过策略。

### `.github/workflows/publish.yml` 关键约束（改它之前先读懂）
- 触发：`push` 到 `v*` tag。版本不一致会直接失败。
- **不要**在 setup-node 里设 `registry-url`：它会写 `_authToken=${NODE_AUTH_TOKEN}` 占位符，让 npm 以为「已有凭据」从而跳过 OIDC 交换 → 404/401。
- trusted publishing 需要 `npm >= 11.5.1`（Node 24 自带 11.x，无需升级）。

---

## DSH 版本兼容（升级 DSH 后插件报「不兼容」时）

DSH 按运行版本校验插件；不匹配就跳过 bundle 或禁用某一行，报
`incompatible-version`（带 `runtimeVersion` 与未满足的 `requirements`）。

- **先读运行版本**：`cordis_inspect` → `{ platform:'host', provider:'Runtime', method:'getVersion' }`。
- **声明**：`package.json` 写 `engines.dsh`（存在时**只由它决定**，忽略 `peerDependencies` 的
  `@deepseek-ai/dsh-*` 范围）。范围用运行版本作下界、带 prerelease 后缀精确复制：运行
  `0.3.0-rc.1` → `"engines": { "dsh": "^0.3.0-rc.1" }`（接受 `0.3.0-rc.1`/`0.3.0`/`0.3.x`，不接受 `0.2.x`）。
- **不要谎报兼容**：跨大版本先读 `docs/upgrade-guide/README.md`（安装目录 asar 内，用 file-read 工具），
  再把 devDependencies 升到目标版本并 `npm run build` —— **让 tsc 暴露全部断裂面**，逐个修。
- 常见断裂（0.2→0.3 实例）：`ModelSelectionRef` 移除（改用 `agent.model.select()`）；
  `internal/update` 监听改 `(resolvedConfig, next)`；`agent/created` 监听需返回 `undefined`；
  `@deepseek-ai/dsh-tools/presentation` 子路径改为从包根导入 `ToolCallView/ToolResultView`。
- 客户端契约仍是 `window.__ModuleLoader__.load({ id: <包名>, factory(require){…} })`；
  `dsh.client.platform`/`inject`/`immediately` 仍有效（0.3 新增可选 `isolation`/script-realm，属增量）。

本地软链接安装（`link:`）的插件想换成 npm 正式版：
```sh
dsh plugin --profile <p> remove <pkg-or-link>   # 先移除软链
dsh plugin --profile <p> add @junerver/dsh-telegram@<version>
```
否则 `plugin_manager` 会报 `restart-required (package-moved)`。

---

## 构建 / 测试

```sh
npm run build          # tsc -p tsconfig.json → dist/
npm run typecheck
node --test test/*.test.mjs    # 注意：历史基线本就有约 51 个环境性失败；只要求「无新增回归」
```

- 纯插件形状：`export function apply / export const inject / export const Config`（见 `src/index.ts`）。
- 改了 `src/index.ts` 的 `version` 必须同步 `package.json`（有测试断言）。

---

## 插件页配置表单（client 半边）

本插件的用户配置直接显示在 **DSH 插件详情页**，靠 Host(`volatile Config`) + Client(`client.js`) 两半，缺一不显示。
细节见 `docs/PLUGIN_CONFIG_UI.md`。要点：
- Host：`Config` 字段**全部 `.volatile()`**（settings 服务只投影 volatile 字段）。
- Client：`client.js` 注册到 slot **`plugins.bundle.config`**，key = **包名**；form 通过 `ctx.get('configForms').get('telegram')`（命名空间 = patch 行 id）读取。
- 不要在 `apply` 里裸调 `ctx.inject(...)`（测试 mock 无 `inject` 会崩）。

---

## 代码变更纪律（避免踩过的坑）

- **动手前先读**：`.github/workflows/`、`README*.md`、`docs/`、本文件，了解既有约定，别凭通用习惯操作（尤其发布、CI、部署）。
- 不要在代码里硬编码写死某个人的本机路径做日志（如 `C:/Users/<name>/*.log`）。
- 改配置持久化：走 `configEditor` / `settings` 服务，别手改用户 profile 的 `cordis.patch.yml`。
- 提交前：`npm run build` 通过、无新增测试失败、`npm pack --dry-run` 里包含必要文件（`client.js`、`dist/`、`cordis.patch.yml`）。

---

## 常用命令速查

| 目的 | 命令 |
|---|---|
| 发版 | `git tag vX.Y.Z && git push origin vX.Y.Z`（**不要** npm publish） |
| 看发布 | `gh run list --workflow=publish.yml` / `gh run watch <id>` |
| 确认已发布 | `npm view @junerver/dsh-telegram version` |
| 本地构建 | `npm run build` |
| 跑测试 | `node --test test/*.test.mjs` |

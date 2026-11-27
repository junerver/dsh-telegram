# 项目Bug审计 & 无损优化报告

- 日期：2026-08-22（定稿：四轮维度轮训完成，8 路并行深审队列结果全部并入并经主审复核）
- 审计模式：【安全轮训代码审计】全程只读。本报告是唯一产物；**未修改任何项目源码/配置/依赖**。
- 审计对象：`dsh-telegram` v0.4.0（Telegram ↔ DeepSeek Harness 桥接插件），`src/` 全部 49 个 TS 文件约 14.4k 行 + 横切面。
- 基线快照：
  - git HEAD `73ec94a`（refactor(index): unify four dispatch surfaces behind one action registry, yellow-2）。**注**：第1轮审计期间观察到的"未提交 Action Registry 工作树改动"已于审计进行中被提交为 `73ec94a`；当前工作树与 HEAD 逐字节一致（仅余未跟踪的杂项文件）。第1轮对该 diff 的人工等价性核对结论继续有效（对象即现 HEAD 内容）。
  - `tsc --noEmit` 通过（strict 模式零错误）。
  - `npm test` **416/416 全绿**（含 Action Registry 改动构建后）。
- 记忆驱动来源：`docs/code-review-2026-08-21.md`（上一轮全量审查：8🔴已修 / 18🟠待复核 / 20+🟡 / 12🔵）、git 近期修复史、根目录 task_plan/findings 工程决策记录。

## 审计方法

1. 记忆复核：对上一轮报告中声明"仅修复🔴级"后遗留的 18 条🟠风险逐条在当前工作树重新定位裁决（仍存在/已修复/部分修复）。
2. 新鲜扫描：对全部源码文件按【第1轮】维度（语法/隐性Bug/边界/空指针/未捕获异常/参数校验）并行深审；随后轮次递进【第2轮性能冗余】→【第3轮工程质量】→【第4轮业务风险/并发/兼容】。
3. 主审二次验证：每条上报发现由主审在源码中沿调用链复核后才收入本报告，杜绝脑补。
4. 所有修复建议遵循：功能100%一致、增量修复、不删原有逻辑、无新依赖、可随时回滚。

## 问题总览

| 级别 | 含义 | 数量 | 说明 |
|---|---|---|---|
| 🔴 致命 | 崩溃/数据丢失/安全突破 | **0** | 未发现 |
| 🟠 严重 | 功能失效/卡死/泄漏/安全风险 | **4** | 自授权门缺失、浏览无根约束、deleteSession 路径注入、最终答案投递失败无降级 |
| 🟡 一般 | 边界缺陷/竞态/性能问题 | **33** | 详见各节，均附无损修复片段 |
| 🔵 优化建议 | 冗余/可读性/精简 | **25+** | 详见第五、六、九、十一节 |

四轮维度覆盖：第1轮（语法/隐性/边界/空指针/未捕获/校验）＝8 路并行全量扫描；第2轮（性能/冗余/内存/超时）＝上轮12🔵逐条裁决+新发现；第3轮（工程规范/冗余/分层）＝🟡清单复核+死代码验证；第4轮（业务风险/并发/兼容/扩展）＝18🟠逐条裁决+竞态新发现+扩展缝契约核查。

---

## 一、已确认问题（主审验证完毕）

### A-1.【仍存在】`m:allowthis` 白名单可自授权（上轮🟠-1 复核确认）

【问题位置】`src/telegram/router.ts:91` + `src/index.ts:2846-2852`（另见 `src/index.ts:1874`、`:4191` 两处卡片按钮入口）
```ts
// router.ts:91
if (!deps.isAllowed(chatId) && data !== "m:allowthis") return;
```
```ts
// index.ts:2846 case "allowthis":
if (!isChatAllowed(state.config, chatId)) {
  state.config.security.allowedChatIds.push(chatId);
  ...持久化
```

【问题等级】严重（安全边界）
【Bug成因】回调白名单对 `m:allowthis` 硬编码放行；该动作把任意 chatId 写入 `security.allowedChatIds` 并持久化。任何能搜到 bot 的陌生人在未授权聊天里收到任意一条 bot 消息（或通过 /start 触发的欢迎卡）即可点"➕ Allow this chat"完成自授权，获得整台 harness 的会话/文件/命令控制权。
【风险影响】陌生人一键获得全盘控制权（读文件、执行命令、动凭证）。单人自用属刻意的 bootstrap 通道，但 bot 用户名一旦泄露即成公网入口。
【安全优化方案】无损做法＝默认行为不变、增加可选收紧开关：
1. `src/config.ts` 的 config schema 增加 `security.selfAllow: boolean`（缺省 `true`，保持现状，正向兼容）；
2. `index.ts` `case "allowthis"` 分支开头加一行守卫：
```ts
if (state.config.security.selfAllow === false) {
  await uiSend(chatId, "❌ Self-allow is disabled. Ask the owner to add this chat.", { parse_mode: "HTML" });
  return openMenuAt(chatId, menuPageIndex.get(chatId) ?? 0);
}
```
3. README(.zh) 信任模型一节补一行说明。需要更紧的部署把 `.pi/telegram.json` 里 `security.selfAllow` 设为 `false` 并用 `/telegram allow <chatId>` 配对。
【是否破坏性改动】无破坏（缺省值保持现行为；新增键向后兼容旧配置文件）
【回归验证方式】① 不改配置：点 Allow this chat 仍可授权（现有 menu 测试路径不回退）；② 设 `selfAllow:false` 后点击只收到拒绝文案且 `allowedChatIds` 不变；③ 全量 `npm test` 通过。

### A-2.【新发现·优化建议】`parseJsonWithRevision` 结果被二次解析（冗余但安全）

【问题位置】`src/index.ts:3465`、`:3483`、`:3505`（对照定义 `src/harness/adapters/settings.ts:62-80`）
【问题等级】优化建议（冗余逻辑，非 bug）
【Bug成因】`parseJsonWithRevision` 内部已用 `JSON.parse` 验证并返回 `{ json }`；三个调用点拿到返回值后又各自 `JSON.parse(parsed.json)` 一次。因入参已验证，第二次解析不会抛错——纯重复计算，无正确性风险。
【风险影响】无可感知影响（每次命令多一次解析，微秒级）；仅维护噪音。
【安全优化方案】让 `parseJsonWithRevision` 返回 `{ json, value, revision? }`（内部解析一次复用），三个调用点改用 `parsed.value`。函数签名向后兼容（新增字段）。
【是否破坏性改动】无破坏
【回归验证方式】`npm test`（settings 相关用例）+ 手测 `/settings set`、`/settings section`、`/settings mutate` 三命令正常/畸形输入各一。

---

## 二、第2轮维度复核：上轮 12 条🔵性能项在当前树的裁决

主审逐条实证（非转抄），行号以当前工作树为准：

| # | 项目 | 裁决 | 现行位置 |
|---|---|---|---|
| B1 | 事件刷新风暴无节流 | **仍存在**（部分缓解：bar 有 per-chat 防抖、子代理计数共享同步、面板同文本跳过；但 `notifyStateChange→refreshAllPanels` 主通道仍每事件全量渲染） | `bridge.ts:170,204,216,521,534,538` → `index.ts:3748` |
| B2 | `chatIdForAgent` 多点线性扫描 | **已修复**（`chatByAgent` 反向索引，O(1)，touch/bindAgent/detach 同步维护） | `bridge.ts:108,158-165,187-188` |
| B3 | `listSessionDetails` 串行读全部冷日志 | **仍存在** | `sessions.ts`（嵌套 for+await readRaw） |
| B4 | `searchSessions` 提前退出缺失 | **大体已修复**（pushHits 内 `hits.length>=limit` 早退 + 持久化循环 break）；残留 `liveSessions(ctx)` 双调（两次 Map 构建） | `sessions.ts:493,496-497` |
| B5 | `readTrajectory` 每回合 O(n) 找 endSeq | **已修复**（rawTurns 直接携带 endSeq 驱动分页） | `sessions.ts:577-611` |
| B6 | llm 目录构建两层全串行 | **仍存在** | `llm.ts:74-81` |
| B7 | downloads 导出缝每次 readdir+动态 import 不缓存；`Buffer.concat(chunks.map(Buffer.from))` 双重复制 | **仍存在** | `downloads.ts:37,49,119` |
| B8 | `sendWorkspaceAttachments` 最多 10×50MB 全量读入内存、串行发送 | **仍存在** | `index.ts:470,484,524` |
| B9 | splitText 每分片从 0 重扫标签栈 | **仍存在**（仅超长输出有感） | `html.ts splitText` |
| B10 | `renderStatus` 内 `progressFor(chatId)` 连调 4 次 | **仍存在** | `index.ts:727-728` |
| B11 | openclaw teardown 不清定时器 | **已修复**（teardown 先 `clearTimers(draft)` 再 `chats.clear()`；heartbeat unref） | `openclaw.ts:385,391,412,510` |
| B12 | markdown 表格 cellDisplayWidth 每格双算 | **仍存在** | `markdown.ts:164,172` |

### B-1.【仍存在·一般】事件刷新风暴：每个 bridge 事件触发全聊天面板重渲染

【问题位置】`src/harness/bridge.ts:170-177`（notifyStateChange 直调 onStateChange）、`:204/:216/:521/:534/:538` 五个触发点；`src/index.ts:3748-3763`（refreshAllPanels 遍历 `state.chats` 做 renderStatus+refresh+scheduleBarSync）
【问题等级】一般（性能）
【Bug成因】tool/call、tool/result、step/start、step/end、assistant/message、turn/start、agent/status 等 15+ 高频事件各自调用 notifyStateChange；每次都同步遍历所有授权聊天执行完整状态渲染与消息编辑。已有的缓解（子代理计数共享、同文本跳过、bar 防抖）不覆盖"渲染前段"本身。
【风险影响】长回合流式期间 Telegram API 编辑请求量放大数倍；多聊天挂载时 CPU 与 429 风险线性放大。
【安全优化方案】在 `refreshAllPanels` 入口加尾触防抖（不改任何调用方语义，仅合并窗口内的重复刷新）：
```ts
let panelRefreshTimer: ReturnType<typeof setTimeout> | undefined;
function refreshAllPanels(): void {
  if (!state.transport) return;
  if (panelRefreshTimer !== undefined) return; // 合并窗口内的重复触发
  panelRefreshTimer = setTimeout(() => {
    panelRefreshTimer = undefined;
    refreshAllPanelsNow();
  }, 300);
}
```
把现函数体改名为 `refreshAllPanelsNow()` 原样保留；teardownMount 中补 `if (panelRefreshTimer) { clearTimeout(panelRefreshTimer); panelRefreshTimer = undefined; }`。300ms 内的多次事件只渲染一次，最终状态一致（幂等渲染）。
【是否破坏性改动】无破坏（纯时序合并，最终渲染内容不变；teardown 清理定时器防跨挂载泄漏）
【回归验证方式】现有 ui-lane 集成测试（面板刷新断言）+ 手测：连续 tool 事件后 Status 面板最终值正确、无 "message is not modified" 告警增量。

### B-3.【仍存在·一般】listSessionDetails 对全部冷日志做 N 次串行读+全量 JSONL 解析

【问题位置】`src/harness/adapters/sessions.ts`（listSessionDetails：外层 live 循环后 `for (const header of await persistence.list())` 内 `await persistence.readRaw(header.id)` 逐个 await）
【问题等级】一般（性能）
【Bug成因】Sessions 卡每次打开、面板每次刷新相关路径都要顺序读取并解析所有持久化会话日志；冷日志越多延迟线性增长且全程串行。
【风险影响】会话数上百时卡片打开秒级延迟；阻塞同一 serialize-per-key 链上的后续操作。
【安全优化方案】保持结果顺序不变的有界并发（Promise.all 分批，批大小 8）+ 按 `header.mtimeMs` 的模块级 Map 缓存（mtime 未变直接复用上次解析的标题/摘要子集）。不改变返回结构与排序。
【是否破坏性改动】无破坏
【回归验证方式】sessions 相关测试全绿 + 手测 Sessions 卡打开内容与改造前一致。

### B-4r.【仍存在·优化建议】searchSessions 残留 `liveSessions(ctx)` 双调

【问题位置】`src/harness/adapters/sessions.ts:493`（live 扫描循环内联调用）与 `:496-497`（`const live = liveSessions(ctx)` 再建一次 Map 用于去重）
【问题等级】优化建议（冗余）
【Bug成因】同函数两次构建 live 会话 Map；第二次仅用作 `live.has(id)` 去重。
【风险影响】微小的重复分配；逻辑噪音。
【安全优化方案】把第一次循环改为先 `const liveMap = liveSessions(ctx); for (const [id, session] of liveMap) pushHits(...)`，下游复用 `liveMap`。
【是否破坏性改动】无破坏
【回归验证方式】search 相关测试。

### B-6.【仍存在·一般】llm 目录构建两层全串行

【问题位置】`src/harness/adapters/llm.ts:74-81`（provider 逐个 await listModels；provider 内 model 逐个 await resolveModelInfo）
【问题等级】一般（性能）
【Bug成因】对照 `models.ts:28-38` 已并行化，llm.ts 仍是双层顺序 await；模型目录打开延迟 = Σ(provider+model) 往返。
【风险影响】Models 卡/模型选择延迟随目录规模线性放大。
【安全优化方案】两层各改 `Promise.all`（保持结果拼接顺序：先并行 provider，再在每个 provider 内并行 model）。失败语义保持现状（沿用现有 try/catch 分类）。
【是否破坏性改动】无破坏
【回归验证方式】llm/models 测试 + 手测 Models 卡内容一致。

### B-7.【仍存在·一般】downloads 导出缝无缓存 + Buffer 双重复制

【问题位置】`src/harness/adapters/downloads.ts:37`（每次 `readdirSync(profiles)`）、`:49`（每次动态 `import(moduleUrl)` 无负缓存）、`:119`（`Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))`）
【问题等级】一般（性能）
【Bug成因】每次下载文件都重新探测缝并重新 import；100MB 文件先 map 出等量拷贝再 concat，峰值内存翻倍。
【风险影响】大文件下载峰值内存 ~2×；每次调用付文件系统探测成本。
【安全优化方案】① 模块级 `let seamCache: Promise<...> | undefined`（含失败负缓存：reject 后置 undefined 允许重试）；② `Buffer.concat(chunks)` —— chunks 已是 Buffer 时 concat 本身即拷贝，无需 map(Buffer.from)。两处均为行为等价的局部替换。
【是否破坏性改动】无破坏
【回归验证方式】downloads 测试 + 手测下载一个中等文件字节一致。

### B-8.【仍存在·一般】sendWorkspaceAttachments 全量读入内存且串行发送

【问题位置】`src/index.ts:470`（ATTACH_MAX_BYTES=50MB）、`:524`（`await readFile(abs)` 整文件入内存）
【问题等级】一般（性能/内存）
【Bug成因】最多 10 个附件×50MB 全部整读进 Node 内存后逐个发送；发送前已有大小校验，整读只为拿 Buffer。
【风险影响】极端场景 ~500MB 峰值内存；串行发送拉长总时长。
【安全优化方案】第一步无损优化：发送成功后立即释放引用（buffer 置出作用域）已是现状；增量改进为逐个"读→发→弃"（当前已是串行，仅需确认 buffer 不被数组持有——若持有改为局部变量）；进一步可用 `fs.createReadStream` + grammy 的 InputFile 流式上传（需验证 grammy 支持度，作为可选步骤单独提交）。
【是否破坏性改动】无破坏（第一步零行为差异；流式为可选增强）
【回归验证方式】media 测试 + 手测多附件工作区发送顺序与内容一致。

### B-10.【仍存在·优化建议】renderStatus 单次渲染连调 progressFor 4 次

【问题位置】`src/index.ts:727-728`
【问题等级】优化建议（冗余）
【Bug成因】模板串内 `progressFor(chatId)` 出现 4 次（undefined 守卫 + objective/step/tools 取值），每次内部重算快照。
【风险影响】微小重复计算；可读性差。
【安全优化方案】提取 `const progress = chatId !== undefined ? progressFor(chatId) : undefined;` 后复用（同函数 ：1240 处已有正确写法可对齐）。
【是否破坏性改动】无破坏
【回归验证方式】status 面板渲染测试。

### B-12.【仍存在·优化建议】markdown 表格列宽双算

【问题位置】`src/telegram/markdown.ts:164`（求最大列宽时算一遍）、`:172`（渲染 padding 时每格再算一遍）
【问题等级】优化建议（冗余）
【Bug成因】cellDisplayWidth 在宽度矩阵构建与单元格渲染两个阶段对同一批字符串重复计算。
【风险影响】宽表渲染耗时×2（仅大表格有感）。
【安全优化方案】：164 行处把每格宽度存入 `widthMatrix[row][col]`，172 行直接查表。
【是否破坏性改动】无破坏
【回归验证方式】markdown 表格测试（既有用例应全绿）。

---

## 三、第1轮新鲜发现（队列D：sessions/interactive/models/llm/presets/plugins，主审已复核）

### D-1.【新发现·严重】deleteSession 将未校验的原始 sessionId 直接拼进 `rm -rf` 路径

【问题位置】`src/harness/adapters/sessions.ts:992-1003`（deleteSession）；调用点 `src/index.ts:2291`（`payload["sessionId"] ?? ""`）
```ts
const candidates = [...new Set([encodeSegment(sessionId), sessionId])];
...
for (const candidate of candidates) {
  const dir = join(root, project.name, candidate);
  if (existsSync(dir)) await rm(dir, { recursive: true, force: true });
```
【问题等级】严重（潜伏高危：现调用链只传内部真实 id，但 token payload 可被已授权 chat 任意伪造）
【Bug成因】`SessionId` 是纯编译期品牌类型、无运行时校验（dsh-session 实现即 `return id`）；deleteSession 把原始 id 与 `encodeSegment(id)` 并列作为目录候选名参与 `join`。`sessionId=""` 时 `join(root, project, "") === root/project` → **递归删除整个项目会话目录**；含 `../` 的 id 可越出 sessions 根。`payload["sessionId"] ?? ""` 的空串兜底恰好命中最危险形态。同仓库 `media.ts:57` 对同源数据有消毒先例，此处是唯一漏网点。
【风险影响】已授权 chat（或经 A-1 自授权的陌生人）可用伪造 callback 一次清空某项目全部会话日志，或越界删除文件系统其他目录。
【安全优化方案】入口消毒（对合法 id 逐字节无损）：
```ts
const safeId = sessionId.replace(/[/\\]/g, "_").slice(0, 200);
if (sessionId === "" || sessionId === "." || sessionId === ".." || safeId !== sessionId.trim()) {
  return fail(`invalid session id: ${JSON.stringify(sessionId.slice(0, 50))}`);
}
```
置于 deleteSession 取得 sessionId 之后、任何文件操作之前；`encodeSegment` 候选保留不变。
【是否破坏性改动】无破坏（合法内部 id 不含 `/`、`\`、空串，行为逐字节不变；仅拦截畸形输入）
【回归验证方式】①现有 session-lifecycle 测试全绿；②新增单测：`deleteSession(ctx, "")` 与 `deleteSession(ctx, "../x")` 返回 fail 且 sessions 目录完好；③合法 id 删除行为与改造前一致。

### D-2.【新发现·一般】plugins.togglePlugin 持久化调用在 try 之外，异常逃逸违背自身设计注释

【问题位置】`src/harness/adapters/plugins.ts:224`（`persistPatch(...)` 在 try 块外；对照 `:225` 注释"持久化失败只体现在消息文本"）
【问题等级】一般
【Bug成因】persistPatch 内部是 readFileSync/writeFileSync 同步 IO；EACCES/ENOSPC 时 async 函数直接 reject，而非转成 fail 文案。开关已生效但用户只见通用失败。
【风险影响】命令侧出现未预期 rejection（依赖上层兜底才不至于崩）；提示与实际状态不一致。
【安全优化方案】把 persistPatch 移入现有 try（或独立 try/catch 转 `fail(...)` 文本，保持返回 ok:true + 文本注明"内存已生效但持久化失败"）。
【是否破坏性改动】无破坏
【回归验证方式】plugin-install 测试 + 注入只读盘场景手测。

### D-3.【新发现·一般】switchAgentPresetMidSession 两条失败路径遗留孤儿 fork 会话

【问题位置】`src/harness/adapters/presets.ts:129-132`（resume 失败）、`:146-154`（recompose 失败）
【问题等级】一般
【Bug成因】`store.fork` 已创建新会话（roster + 磁盘）之后，resume/recompose 失败直接 return fail，未清理 fork 产物 → 每次失败稳定累积幽灵会话。
【风险影响】会话列表污染；磁盘日志残留。
【安全优化方案】失败路径补 `void deleteSession(ctx, fork.childId).catch(() => {})`（清理失败静默，不影响原错误上报）。
【是否破坏性改动】无破坏
【回归验证方式】presets 测试 + 模拟 resume 失败断言无孤儿。

### D-4.【新发现·优化建议】question 卡 abort 监听器在三条结算路径均不移除

【问题位置】`src/harness/adapters/interactive.ts:399`（注册）；对照 approval 侧 `settle():467` 有对称移除
【问题等级】优化建议
【Bug成因】submit/cancel/detach 结算时不移除 signal 上的 abort 监听器；闭包滞留至 signal 被 GC。功能无害（结算后回调有守卫），仅不对称。
【风险影响】长会话大量提问时监听器闭包滞留内存。
【安全优化方案】结算路径补与 approval 侧相同的 `signal.removeEventListener("abort", ...)`。
【是否破坏性改动】无破坏
【回归验证方式】interactive 测试全绿。

### D-5.【新发现·优化建议】llm.modelCatalog 的 listProviders() 未包 try，与 providerCatalog 契约不一致

【问题位置】`src/harness/adapters/llm.ts:71`（对照 `:111-125` providerCatalog 的异常包装）
【问题等级】优化建议（防御一致性）
【Bug成因】现有调用点均有 cardLoad/menucheck 兜底，故无活跃故障；但两个同级导出的异常契约不一致。
【风险影响】未来新调用方按 providerCatalog 的"永不抛"假设使用会踩坑。
【安全优化方案】与 providerCatalog 同样包 try 转 fail 结果。
【是否破坏性改动】无破坏
【回归验证方式】llm 测试。

> 队列D同轮核实为误报排除（未收录）：listQueue/updateQueueItem inbox 断言、selectAgentPreset 同步 cast、scanMeta createdAt 强转、readHistory limit NaN、readTrajectory 分页终止性、TokenRegistry 单次消费、askViaTelegram 双失败路径——均沿调用链确认被现有边界包含。models.ts 未发现问题。

---

## 四、上轮🟠风险复核裁决（队列B：风险1-9，主审已复核）

| # | 风险项 | 裁决 | 等级 |
|---|---|---|---|
| 1 | m:allowthis 自授权 | **仍存在**（=本报告 A-1） | 严重 |
| 2 | resolveAgent legacy 回落 | **部分修复**：touch() 排他驱逐✅（`bridge.ts:154-168`）；对未绑定 chat 回落 lastTouch→agents[0] 仍在（`:146-151`），UI 路径不可达、公开 API 层风险 | 一般 |
| 3 | inboundForAgent 兜底 | **已修复**（`bridge.ts:239-242` 查无 chat 返回 undefined；`this.inbound` 已不存在） | — |
| 4 | 7 个单槽 pending* | **仍存在**（`index.ts:2484-2490,2904`；chatId 守卫✅、无过期❌、/cancel 仅覆盖 3/7、放弃后普通消息被劫持❌） | 一般 |
| 5 | confirm 忽略 payload.agentId | **仍存在**（`payload["agentId"]` 全文件 0 读取点，`:2145` 铸的字段是死载荷；goal-clear-confirm + plugin-run/stop/remove-confirm 共 5 分支现解析） | 一般 |
| 6 | grantedTools 跨挂载累积 | **部分修复**：热重载场景经既有 detach 防线不可达（`interactive.ts:654-656` + `index.ts:229,3889`）；累加式模块单例模式未根除（`:192,427-429`） | 优化建议 |
| 7 | host/workspace 浏览无根约束 | **仍存在**（`host.ts:77,128,139` + `workspace.ts:69`，resolve 后直用，无任何根校验） | 严重 |

### B-2r.【一般】bridge.resolveAgent 对未绑定 chat 的 legacy 回落可"静默夺绑"（API 层）

【问题位置】`src/harness/bridge.ts:146-151`；对照已修的 touch 排他驱逐 `:154-168`
【Bug成因】为无 chat 上下文的旧调用方保留的 agents[0] 兜底与一对一索引语义冲突；现仓库内 5 个 deliver 调用点都先建会话再投递，故 UI 打不出来，但 `deliver` 是公开 API。
【风险影响】未来调用方/扩展经 ExtensionHost 直调 deliver 传入未绑定 chatId 时，静默抢走活跃聊天的会话绑定。
【安全优化方案】deliverContent 开头加守卫：`chatId !== undefined && !this.chatStates.has(chatId)` 时返回 `{ ok:false, text:"Chat not bound to a session — create one first." }`。现有合法调用方全部先绑定，不受影响。
【是否破坏性改动】无破坏（仅收紧未定义行为）
【回归验证方式】单测：未绑定 chat 调 deliver → ok:false 且原属主不变；已绑定 chat 正常投递。

### B-4r.【一般】7 个单槽 pending* 输入态：无过期、取消覆盖 3/7、放弃后劫持

【问题位置】`src/index.ts:2484-2490`（6 个）+ `:2904`（pendingRename）；消费守卫 `:4196-4261`；`/cancel` `:3077-3088` 仅清 presetCopy/mkdir/pluginAdd
【问题等级】一般
【Bug成因】per-chat 流程状态用模块级单槽而非 per-chat 容器；无 TTL；rename/steer/search/subagentPrompt 四个无取消途径（help 文案却宣传 /cancel）。
【风险影响】双聊天并行操作先来者流程静默丢失；单聊天放弃流程后下一条普通消息被劫持（steer 进旧 sessionId、mkdir 写错目录）。
【安全优化方案】收敛为 `Map<chatId, {kind, expiresAt, payload}>` + onUserText 入口统一判过期 + `/cancel`/ejectChat/teardown 走同一 delete；消费分支语义逐一平移（chatId 守卫由 Map 键天然保证）。TTL 建议 5 分钟。
【是否破坏性改动】无破坏（外部 token/命令契约不变）
【回归验证方式】单测：A/B 双 chat 进入同型流程互不覆盖；过期回退普通投递；/cancel 七种 kind 全覆盖。

### B-5r.【一般】5 个 confirm/action 分支忽略（或不携带）mint 时的 agentId

【问题位置】`src/index.ts:2145`（goal-clear mint 带 agentId）vs `:2045,2155-2156`（currentAgent 现解析）；plugin 三兄弟 `:2377,2389,2410`（token 连 agentId 都不带，`:1812-1813,2404`）
【问题等级】一般
【Bug成因】dispatchToken 顶部统一解析 agent、各分支顺手复用；无"优先 payload.agentId"约定。
【风险影响】渲染卡片→点击之间若同 chat 切换会话，Clear/Run/Stop/Remove 落到新会话作用域（清错 goal、启停错插件）。
【安全优化方案】dispatchToken 收口：payload.agentId 存在且能 get 到则优先，否则回退 currentAgent；并为 plugin-run/stop/remove(-confirm/-cancel) 五个 token 补铸 `agentId`。payload 缺字段时行为与现状一致。
【是否破坏性改动】无破坏
【回归验证方式】单测：mint 后切换会话点击 confirm，断言作用于 mint 时 agentId。

### B-7r.【严重】Host/Workspace 浏览与建目录无根目录约束（与 A-1 复合放大）

【问题位置】`src/harness/adapters/host.ts:75-80`（listDirectory）、`:126-134`（createDirectory）、`:139`（openPath）；`src/harness/adapters/workspace.ts:65-74`（createWorkspace）
【问题等级】严重（单人自用属刻意信任模型；多 chat/自授权场景等同全盘暴露）
【Bug成因】适配层照搬 web ApiProxy 语义，信任边界完全押在 chat 白名单上，而白名单可被 A-1 自助扩容——两项复合：陌生人→自授权→全盘浏览/mkdir（含 ~/.ssh）。
【风险影响】任意目录枚举、文件探测、任意可写位置建目录。
【安全优化方案】可选 `security.browseRoots?: string[]`（缺省 undefined = 行为不变，配置后生效）+ `assertBrowsable(path, roots)` 前缀校验（`resolve` 后比较 `root + sep`），四个入口统一调用；README 补信任模型。
【是否破坏性改动】无破坏（缺省逐字节不变；配置属管理员主动收紧）
【回归验证方式】单测：配置根内成功/根外 fail/未配置两者皆成功。

---

## 五、第3轮维度复核：工程质量/冗余（主审逐条实证）

上轮🟡清单中已被后续提交消化的项（逐一验证✅）：死代码清单全部清除（pendingWorkspaceCreate、ephemeral lastText/lastMarkup、6个死导出、2个再导出）；`LIVENESS_HEARTBEAT_MS` 收敛为单一定义（`goal-progress.ts:92`）；transport 四个媒体方法已统一 `sendMedia` 入口（`transport.ts:325`）；settings 三胞胎已收口 `withSettingsWrite`（`settings.ts:115`）；`REASONING_DEFAULT` 现有真实使用点（`index.ts:1044`）；status.ts 不可达三元与 subagents.ts AbortSignal 已按设计意图重构并留注释；reasoning.ts 死兜底已删。

以下为**仍存在**的工程项：

### R3-1.【优化建议】withTimeout 双写

【问题位置】`src/telegram/transport.ts:16`（无 label 版）与 `src/index.ts:679`（带 label 版）
【问题等级】优化建议（冗余）
【Bug成因】同一超时包装逻辑两处实现，签名略异。
【风险影响】行为漂移风险（一处改进另一处漏）。
【安全优化方案】telegram 层保留自身实现（分层边界：telegram/ 不 import dsh，index 属装配层可下放）；建议把带 label 版下沉到 `src/telegram/` 内共享或保持现状并在两处注释互指。**鉴于分层约束，本项标记为"可选"，不强制。**
【是否破坏性改动】无破坏
【回归验证方式】transport/index 测试全绿。

### R3-2.【优化建议】serialize-per-key 链 5 份手写 + noop ×3

【问题位置】`src/telegram/router.ts:46`、`src/telegram/status-panel.ts:24,56`、`src/telegram/ephemeral.ts:32,129`、`src/telegram/queue.ts:112,143`、`src/index.ts:793-846`（sessionCreateChains）
【问题等级】优化建议（冗余）
【Bug成因】同构的 per-key promise 串行化模式五处手写、noop 三处定义；历史上该模式的复制漂移正是若干竞态缺陷的来源。
【风险影响】维护成本；新代码易再抄一份。
【安全优化方案】在 `src/telegram/` 新增 `serializePerKey(map, key, run)` 小助手（约10行），五处调用点逐一等价替换；noop 合并为单处导出。纯内部去重，外部契约不变。
【是否破坏性改动】无破坏
【回归验证方式】router/ephemeral/status-panel/queue 既有测试全绿。

### R3-3.【优化建议】baseDelayMs:500 字面量三处

【问题位置】`src/index.ts:318`、`:3981`（字面量）+ `src/telegram/queue.ts:78`（默认值第三份）
【问题等级】优化建议
【Bug成因】重试基础延迟缺省值散落三处，改一处漏两处。
【风险影响】配置语义漂移风险。
【安全优化方案】index.ts 两处引用 queue 导出的默认常量（`export const DEFAULT_RETRY_BASE_DELAY_MS = 500`），queue 自身用同一常量。
【是否破坏性改动】无破坏
【回归验证方式】queue 测试。

### R3-4.【优化建议】dshHome 解析未复用既有助手

【问题位置】`src/harness/adapters/plugins.ts:81` 手写 `process.env.DSH_HOME ?? join(homedir(), ".dsh")`，而 `mode.ts:20` 已有等价 `dshHome()`；`downloads.ts:33` 只读 env 不回落（该项归 C 队列裁决）
【问题等级】优化建议
【Bug成因】同一解析逻辑两种写法并存。
【风险影响】未来调整 home 解析规则时漏改。
【安全优化方案】plugins.ts 改 import { dshHome } from "./mode.js"（同目录内聚，不破坏分层）。
【是否破坏性改动】无破坏
【回归验证方式】plugins 测试。

### R3-5.【优化建议】capabilities.CAPABILITY_LABELS 恒等映射

【问题位置】`src/harness/adapters/capabilities.ts:61-70`（label===key 的恒等映射）+ 文件头注释宣称"Every adapter consults this first"与实际用途（仅 /capabilities 展示）文档漂移
【问题等级】优化建议
【Bug成因】映射当前无信息量；注释描述与实际架构不符。
【风险影响】误导后续维护者。
【安全优化方案】最小改动＝修正文件头注释为"展示用标签表"；可选＝删除恒等映射直接用 key（涉及展示层，非必须）。
【是否破坏性改动】无破坏（只改注释为零风险；删映射需过 capabilities 测试）
【回归验证方式】capabilities 测试。

### R3-6.【优化建议】telegram 层 type-only 引用 cordis Context

【问题位置】`src/telegram/goal-progress.ts:10`（`import type { Context } from "@deepseek-ai/cordis"`）、`:106`（attach(ctx: Context)）
【问题等级】优化建议（分层纯度）
【Bug成因】type-only import 无运行时依赖，但让 telegram 层类型上耦合 host 上下文形状。
【风险影响】无运行时影响；轻微架构噪音。
【安全优化方案】attach 参数改为结构化最小类型 `{ on(event: string, listener: (...args: never[]) => unknown): () => void }`（现有用法子集）。**可选**，不影响功能。
【是否破坏性改动】无破坏
【回归验证方式】goal-progress 测试 + typecheck。

---

## 六、队列A：Action Registry（commit 73ec94a）行为等价性审计 —— 结论：无回归

方法与覆盖：15 个 hunk 全部核对；三个 dispatcher 新旧 case 标签全集程序化 diff（167=167 一致）；迁移文案 `\uXXXX` 归一化后码点级比对；19 个注册表 key × 47 个查找点交叉校验（0 缺失/0 重复/0 未用）。

**等价性核对清单（16 项全部✅）**：callback/bar/command 三面的 abort（含无 agent 分支的原始串不经 plain()）、bar 无导航副作用、`/stop` 完整 close→abortChatLoops→unbind→reply 链、new 三路差异（callback 开卡 / callback new-default+bar ✨+sendWithLiveBar / command 纯 send 无✨）、compact 参数、15 个 opener 函数与参数、dispatchCommand 的 log+转义包装、`requireCtx()` 与捕获 ctx 同 tick 同对象——文案字节、parse_mode、前缀规则、副作用顺序全部逐字节一致。

### RA-1.【既有bug·一般】token 面"✨ Use default preset"按钮静默无操作（非本重构引入）

【问题位置】生产者 `src/index.ts:1627`（`token({ action: "new-default" })`）；`dispatchToken`（约 `:2037-2489`）62 个 case 中**无** `"new-default"`，落入 `default: return`；callback 面 `case "new-default"`（`:2842`）依赖 `m:new-default` 数据但全仓无生产者 → 该 case 两版均不可达（已用 `git show 6097e55` 确认旧版同样缺失）。
【问题等级】一般（既有 bug；commit message 声称 "19 registry keys back …token routing" 与事实不符——token 面完全未接入注册表）
【Bug成因】New Session 卡用 token() 产出 `t:` 回调 → dispatchToken 无对应 case 静默吞掉。
【风险影响】默认预设按钮无效；注释过度声明误导后续维护者。
【安全优化方案】独立修复（勿混入重构）：dispatchToken 增加 `case "new-default": return actions["new-default"]({ chatId, origin: "token", reply: uiReply(chatId) });`——注意这会把按钮从"无操作"变为"建会话"，属行为变更需产品确认；或至少修正注册表注释的覆盖面表述。
【是否破坏性改动】修复本身为极小兼容改动（现状保持则零改动）
【回归验证方式】`/new` 开卡 → 点按钮观察。

### RA-2.【优化建议】`ActionOrigin` 的 `"token"` 成员与 ActionContext 三个字段为死代码

【问题位置】`src/index.ts:1946`（type 含 "token" 但实际只构造三种）、`:1950-1953`（payload?/args?/messageId? 无任何 entry 读取；dispatchCallback 构建时也未附带 payload）
【问题等级】优化建议
【Bug成因/风险影响】未来若从 token 面路由 `new`，`origin:"token" !== "callback"` 会静默走建会话分支而非开卡分支——正是重构想消灭的静默漂移类。
【安全优化方案】删除 "token" 成员与三个死字段；或让 `"new"` entry 对未知 origin 显式开卡。
【是否破坏性改动】无破坏　【回归验证方式】tsc 通过 + 三面冒烟。

### RA-3.【优化建议】`Record<string,…>` 放弃编译期 key 检查

【问题位置】`src/index.ts:1981`
【问题等级】优化建议（现状 47 查找点已验证全命中，风险只在后续编辑）
【安全优化方案】改 `satisfies Record<string, Handler>` + `type ActionKey = keyof typeof actions`，拼写错误编译期报错。
【是否破坏性改动】无破坏　【回归验证方式】故意写错 key 应编译失败。

### RA-4.【优化建议】actionCtx 在每次回调事件无条件构建

【问题位置】`src/index.ts:2757,2972,3028`
【问题等级】优化建议（每次回调一次多余分配，无可观测影响）
【安全优化方案】迁入各 case 内构建，或保持现状（可读性优先）。【是否破坏性改动】无破坏

---

## 七、队列F1：index.ts 前半（1-2300行）新鲜发现 —— 主审已抽查复核

### RF-1.【一般·多聊天场景偏严重】回调 token 全局共享、id 可预测且不绑定 chatId

【问题位置】`src/index.ts:351-353`（mint 无 chat 维度）、`:2498-2511`（take 仅按 id）；机制根源 `src/telegram/tokens.ts:15-33`（进程级单例、counter 自增、明文 `t:<id>`）
【问题等级】一般（多聊天白名单/群场景可升为严重）
【Bug成因】Telegram 官方明确警告 callback_data 可被非官方客户端伪造；router 白名单按"发起 tap 的 chat"放行，但 token 空间全局、take 不校验 tap 来源 chat 与 mint 时 chat 一致；白名单内攻击者可用自定义客户端枚举 `t:<id+k>` 命中其他白名单私聊里待用的按钮 token（如 `session-delete-confirm` 直接信任 payload.sessionId）。
【风险影响】跨聊天替他人执行一次性破坏性动作；miss 枚举泄露 "already ran / older card" 状态 oracle。单用户部署无影响。
【安全优化方案】mint 记录来源 chat 并在 take 校验：
```ts
// tokens.ts
private readonly owners = new Map<number, number>();
mint(payload, chatId) { ...; this.owners.set(this.counter, chatId); }
take(data, chatId) { const id = Number(data.slice(2)); if (this.owners.get(id) !== chatId) return undefined; ... }
```
index.ts take 调用点传入 chatId。
【是否破坏性改动】极小兼容改动（旧卡片 token 失效一次，已有 "older card" 提示兜底）
【回归验证方式】单测：chat A mint、chat B take 返回 undefined；手测双 chat 重放被拒。

### RF-2.【一般】uiSend 的 requireTransport() 在 try 之外 —— 兜底错误上报路径自身可产生 unhandledRejection

【问题位置】`src/index.ts:564-572`（`const t = requireTransport();` 在 try 外）、`:575-578`（notifyDispatchFailure 内 `void uiSend(...)`）
【问题等级】一般
【Bug成因】transport 缺失时 uiSend 返回 rejected promise（这是唯一 reject 源——sendTextFallback 已核实永不 reject）。触发窗口：热重载/teardownMount 清空 transport 后仍有 in-flight dispatch 走到兜底上报；notifyDispatchFailure 是 dispatch 链最后一环，其内部 rejection 无人接住 → 进程级 unhandledRejection（strict 配置下即崩溃，且发生在"报错"路径上）。（主审注：修正本报告第1轮"void uiSend 安全"的初步结论——当时只验证了 fallback 不 reject，漏查 requireTransport 抛出窗口。）
【风险影响】停机竞态下错误上报变成未处理异常。
【安全优化方案】uiSend 自身永不抛：
```ts
const t = state.transport;
if (!t) { log(`uiSend skipped (no transport) chatId=${chatId}`); return undefined; }
```
【是否破坏性改动】无破坏（仅收窄失败面）
【回归验证方式】单测：置空 transport 后调 notifyDispatchFailure，断言无 unhandledRejection。

### RF-3.【一般】openSettingsNamespaceCard 对 view.value 未判空 —— value 为 undefined 时卡片必崩

【问题位置】`src/index.ts:1689`（对照 ：1688 schema 有守卫、`:1690` user 有守卫，唯独 value 漏判）
```ts
`value: ${plain(truncate(JSON.stringify(view.value), 300))}`,
```
【问题等级】一般
【Bug成因】settings 契约 value: unknown 允许 undefined；`JSON.stringify(undefined)` 返回 undefined，truncate 读 `.length` 抛 TypeError → 该 namespace 详情卡永久打不开（每次 tap 失败循环）。
【安全优化方案】一行无损修复：`JSON.stringify(view.value ?? null)`。
【是否破坏性改动】无破坏
【回归验证方式】单测 mock value:undefined 断言渲染出 null；正常 namespace 输出逐字节不变。

### RF-4.【一般】附件上传 workspace 边界校验不解析符号链接 —— symlink 可外带任意文件

【问题位置】`src/index.ts:509-524`（stat/readFile 跟随链接）、`:480-482`（attachWithinWorkspace 纯字符串前缀比对）
【问题等级】一般
【Bug成因】不做 realpath 归一也不拒绝 symlink；pnpm 项目 node_modules/** 大量指向全局 store 的 symlink 是常态，agent 附带此类路径实际读外部文件并发出到聊天。
【风险影响】越界文件读取外带（防御纵深绕过）；危害取决于部署方对该边界的定位。
【安全优化方案】realpath 归一后复检：
```ts
const real = await realpath(abs).catch(() => abs);
if (!attachWithinWorkspace(await realpath(root), real)) { ...拒绝... }
```
或更严：lstat 发现 isSymbolicLink 直接拒。
【是否破坏性改动】极小兼容改动（仅收窄可接受路径集合）
【回归验证方式】workspace 内 ln -s 外部文件验证被拒；普通文件不受影响。

### RF-5.【优化建议】openCard 先注册渲染器后发送 —— 发送失败残留陈旧渲染器，事件刷新会"复活"旧卡片

【问题位置】`src/index.ts:865-873`（联动 `:1477-1494` openTodosCard catch 路径）
【问题等级】优化建议
【Bug成因】refresh 注册先于 ephemeral.replace；replace 抛错时卡片没打开但 activeCardRenderers 已写入，此后任一事件触发 refreshActiveCards 把旧卡重新渲染到当前界面。
【安全优化方案】成功后再注册：把 `activeCardRenderers.set/delete` 移到 `await ephemeral.replace(...)` 之后。
【是否破坏性改动】无破坏
【回归验证方式】注入必然抛错的 replace mock 后触发 settings 事件断言无复活；正常路径 Todos 自动刷新仍工作。

### RF-6.【优化建议】ejectChat 清理清单遗漏 todoSnapshots —— 重加白后首次 todo/write 以陈旧基线做幻影 diff

【问题位置】`src/index.ts:291-311`（ejectChat 清了 10 类状态唯独没有 `todoSnapshots.delete(chatId)`；对照 `:4070-4073` 基线语义、`:4109` 正确清理点）
【问题等级】优化建议
【Bug成因】条目滞留至 teardown 或 session/disposed；重新加白绑回同一 agent 后下一次 todo/write 误判 hadBaseline，基于 eject 前陈旧快照广播幻影增删差异。
【安全优化方案】ejectChat 补一行 `todoSnapshots.delete(chatId);`。
【是否破坏性改动】无破坏
【回归验证方式】eject→重加白→写 todos 应视为首写无 diff 通知。

> 队列F1同轮排除的误报区（已核实干净）：分页 Number 解析守卫齐全、"message is not modified" 已归类成功、键盘 slice 上限齐全、`!` 断言均有前置守卫、定时器均 safeWrap/身份自检、HTML 注入面无遗漏。

---

## 八、队列G：adapters 后半（host/workspace/downloads/media/jobs/goals/credentials/capabilities/commands/compact/compaction-watch/dynamicCordis/feedback/mode/opencodeGo/settings/skills/status/subagents/todos/types）新鲜发现 —— 主审已抽查复核

### RG-1.【一般】host.listDirectory 超 200 条目静默截断：计数失真 + 子目录不可达

【问题位置】`src/harness/adapters/host.ts:82`（`names.slice(0, 200)` 无条件截断、无提示）；消费方 `src/index.ts:1738-1747` 基于截断后数组计数分页
【问题等级】一般
【Bug成因】大目录浏览显示错误的 "N dirs · M files · page x/y"，第 201 个之后的子目录 UI 中彻底不可见不可导航；`/ls` 同样只展示前 200 条无省略提示。
【安全优化方案】利用已有全量 names 补真实计数与提示：返回体新增可选 `totalEntries` 字段 + 文本尾行 `…and N more entries`；消费方按 totalEntries 显示。旧调用方不受影响。
【是否破坏性改动】无破坏（仅新增可选字段）
【回归验证方式】>200 子目录目录上 `/ls` 与 Host 卡对比修复前后；≤200 条输出逐字节一致。

### RG-2.【一般(低)】opencodeGo 对 settings 值形状未收窄 —— `providers["opencode-go"]: null` 时 try 外 TypeError

【问题位置】`src/harness/adapters/opencodeGo.ts:100-108`（守卫只判 `=== undefined`；`goRoute.apiKeyEnv` 在任何 try/catch 之外）
【问题等级】一般（偏低）
【Bug成因】用户可经 /settingsupdate 写入任意 JSON；null 通过守卫后读属性抛 TypeError，provisionOnce 整体 reject，异常路径绕过模块自有降级语义（createSessionForChat 链表现为笼统 "Button action failed"）。
【安全优化方案】守卫收紧：`if (typeof goRoute !== "object" || goRoute === null) { log("skipped …malformed"); return false; }`
【是否破坏性改动】无破坏
【回归验证方式】置 null 后选模型应得 skipped 日志+结构化 fail；合法配置行为不变。

### RG-3.【一般(低)】dshHome() 的 `??` 不兜空串 —— DSH_HOME="" 时附件相对 cwd 落盘

【问题位置】`src/harness/adapters/mode.ts:20`（影响 `media.ts:58` saveDocumentAttachment）
【问题等级】一般（偏低）
【Bug成因】`process.env.DSH_HOME ?? join(homedir(), ".dsh")` 只兜 undefined/null；空串穿透后 `join("", "sessions", …)` 得相对路径，落盘随进程 cwd 漂移。同仓库 downloads.ts:33-34 已示范正确契约（`!== undefined && !== ""`），mode.ts 未对齐。
【安全优化方案】`return home !== undefined && home !== "" ? home : join(homedir(), ".dsh");`
【是否破坏性改动】无破坏（仅在此前必然出错的输入上改变行为）
【回归验证方式】DSH_HOME= 启动发文档：修复前落 `<cwd>/sessions/...`，修复后落 `~/.dsh/sessions/...`；正常设置时路径不变。

### RG-4.【一般(低)】unsetCredential 缺 ref 正则校验（set/describe 均有）

【问题位置】`src/harness/adapters/credentials.ts:100-101`（对照 `:32,:87` 强制 `/^[A-Za-z_][A-Za-z0-9_]*$/`）
【问题等级】一般（偏低）/防御一致性
【Bug成因】调用链直接透传用户参数给服务；ref 常被凭证存储用作 env 文件键名。
【安全优化方案】复用同一正则：非法 ref 返回统一 fail 文案（非法 ref 此前本就不可能 set 成功，无可删除对象受影响）。
【是否破坏性改动】极小兼容改动
【回归验证方式】`/credentialunset FOO-BAR` 被拒；合法 ref 全链路不变。

### RG-5.【优化建议】updateSettings 不拒标量 patch（replace/mutate 均校验）

【问题位置】`src/harness/adapters/settings.ts:127-128`（触发入口 `src/index.ts:3465` 接受任何合法 JSON 含标量）
【问题等级】优化建议（契约一致性）
【安全优化方案】入口加 `if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return fail("settings patch must be a JSON object");`
【是否破坏性改动】无破坏
【回归验证方式】`/settingsupdate <ns> 456` 得明确 fail；object patch 行为不变。

### RG-6.【优化建议】promptSubagent 不拒空文本

【问题位置】`src/harness/adapters/subagents.ts:114`（可达入口：`index.ts:3590` 裸 `/subagentprompt`、`:4234` onUserText）
【问题等级】优化建议
【Bug成因】空文本作为 `[{type:"text", text:""}]` 投递，浪费一轮 turn 且父会话显示已传达假象。
【安全优化方案】入口加 `if (text.trim() === "") return fail("subagent prompt must not be blank");`
【是否破坏性改动】无破坏
【回归验证方式】裸命令得 fail 文案；正常投递链路不变。

> 队列G同轮排除的误报区（已核实干净）：status.ts WeakMap.get(undefined)、compaction-watch NaN threshold（config 加载期强校验拦截）、goals revision 参数来源、media sessionId `..` 边界（净化+宿主生成 id）、withFsTimeout 双 promise 回调、各资源清理配对。types/compact/jobs/commands/capabilities/feedback/workspace/skills/todos/dynamicCordis 十个文件未发现问题。

---

## 九、队列F2：index.ts 后半（2300行-末尾）新鲜发现 —— 主审已抽查复核

### RH-1.【一般(偏高)】`/config set` 与 `/telegram config set` 的 JSON 值内连续空格被折叠 —— 静默数据损坏并持久化

【问题位置】`src/index.ts:3225+3236`（`args.trim().split(/\s+/)` 后 `rest.join(" ")`）、`:4377-4378`（同模式）
【问题等级】一般（偏高）
【Bug成因】命令参数按任意空白切分再用单空格回拼：`/config set a.b {"x":"hello  world"}` 的值被无声改成 `"hello world"`，解析成功无报错，随后 `writeConfig` 落盘。同文件 `/settingsupdate`（`:3453`）用 `args.indexOf(" ")` 切首个空格、保留原文——正确写法已在库内，此两处属遗漏。
【风险影响】语义敏感字符串（提示词/路径/URL）被持久化篡改，用户无从察觉。
【安全优化方案】对齐 settingsupdate 写法：
```ts
const sp = args.indexOf(" ");
const path = args.slice(0, sp === -1 ? undefined : sp);
const jsonText = sp === -1 ? "" : args.slice(sp + 1);
const value = JSON.parse(jsonText);
```
【是否破坏性改动】无破坏（合法输入行为不变）
【回归验证方式】`/config set media.transcribe.model {"a":"x  y"}` 后 `/config get` 确认双空格保留。

### RH-2.【一般】`/goal`//goaledit` 吞尾部数字词 + maxRounds 无正整数校验

【问题位置】`src/index.ts:3358-3360`（goal）、`:3375-3377`（goaledit）；adapters/goals.ts:68-76 直通宿主无校验
【问题等级】一般
【Bug成因】(a) 尾 token 能转数字即被当 maxRounds 吞掉：`/goal Deploy 2.0 to prod` → objective="Deploy"、maxRounds=2；(b) `Number.isFinite` 不设下限/整数约束：`-3`、`0`、`2.5` 原样进入目标系统。
【风险影响】目标文本被静默截断；非法轮次可能导致目标立即判停或宿主侧异常。
【安全优化方案】
```ts
const last = parts[parts.length - 1] ?? "";
const n = Number(last);
const maxRounds = parts.length > 1 && Number.isInteger(n) && n > 0 ? n : undefined;
const objective = maxRounds !== undefined ? parts.slice(0, -1).join(" ") : parts.join(" ");
```
【是否破坏性改动】极小兼容改动（此前接受非法轮次本就是缺陷；纯文字目标不受影响）
【回归验证方式】`/goal Deploy 2.0 to prod` 目标完整；`/goal test 5` 正常；`/goal test -3` 报 usage。

### RH-3.【一般】原生命令菜单注册的 `/todo` 无对应实现 —— 必失败

【问题位置】`src/index.ts:2925`（`{ command: "todo", … }`）vs `:2873,:3165` 只有 `case "todos"`（主审已复核：grep 证实无 `case "todo"`）
【问题等级】一般
【Bug成因】TELEGRAM_COMMANDS 向 Telegram 客户端原生命令菜单注册 `/todo`，dispatchCommand 无该分支也无别名归一化 → 落 default → "Unknown command /todo"。
【风险影响】官方自动补全菜单常驻一个必失败命令。
【安全优化方案】`case "todo": case "todos": return actions["todos"](actionCtx);` 一行修复。
【是否破坏性改动】无破坏
【回归验证方式】命令菜单点 `/todo` 应打开 Todos 卡。

### RH-4.【一般】第一个工作区点"⬆ Move up"被移到列表末尾（anchor=undefined 的 append 语义）

【问题位置】`src/index.ts:2661`（主审已复核原文）
```ts
const anchor = sub === "up" ? items[index - 1]?.workspaceId : items[index + 2]?.workspaceId;
```
【问题等级】一般
【Bug成因】首项 up 时 `items[-1]?.workspaceId === undefined`，宿主 registry 语义为"anchor 省略 = 追加到末尾"（insertWorkspaceBefore → registry.insertBefore(id, undefined)）→ 移到最后。Move up 按钮无条件渲染，必然可触发；顺序经 registry 持久。
【风险影响】排序操作产生与意图完全相反的结果。
【安全优化方案】边界短路：`if (sub === "up" && index === 0) { await uiSend(chatId, "Already first.", …); return openWorkspacesCard(chatId); }`（down 在末位时 append 恰为 no-op，保持现状）。
【是否破坏性改动】无破坏
【回归验证方式】首项点 Move up 后仍在首位；第二项上下移行为不变。

### RH-5.【一般】`s:<id>:queue` 卡的 q: 回调错用聊天绑定 agent —— 非绑定会话的队列按钮必失败

【问题位置】`src/index.ts:2625-2634`（卡片按 s:<id> 会话列出队列）vs `:2673-2707`（q: 回调固定 `currentAgent(chatId)`）
【问题等级】一般
【Bug成因】生成的按钮回调只有 `q:<itemId>:r|s` 不含会话 id；卡片会话 ≠ 绑定会话时 updateQueueItem 落在错误 agent 上 → "queue-item-not-found"，用户被误导为条目已被消费。
【安全优化方案】回调编入会话 id（`q:<sessionId>:<itemId>:r` 或 token payload{sessionId,itemId}），消费端优先 payload 的 sessionId（旧卡无该字段时回退现行为）。
【是否破坏性改动】极小兼容改动
【回归验证方式】绑定 A、从 B 详情卡进 Queue 点 Delete 应精确删 B 的条目。

### RH-6.【一般(低)】Bar 载体收起/恢复异步乱序 —— 孤儿载体消息永久残留

【问题位置】`src/index.ts:3847-3871`（setBarCollapsed）与 `:3798-3842`（dropBarCarrier/replaceBarCarrier）；`state.barCarriers.set` 多异步流竞争写
【问题等级】一般（低）
【Bug成因】两条 fire-and-forget 链无世代号/互斥；快速连点 收起→返回 时交错，后完成者覆盖映射，先发出的载体成为无人跟踪的孤儿（带完整 reply keyboard）。
【安全优化方案】每 chat 单调世代号：进入交换前 `const gen = ++barSwapGen.get(chatId)`，每个 await 后校验 gen 失配即放弃；或整链串入该 chat 的 uiChains 队列。
【是否破坏性改动】无破坏
【回归验证方式】真机快速交替 收起/返回 各 5 次，5s 后应只剩一条载体。

### RH-7.【优化建议】两处 service 广播单点失败即中断剩余 chat

【问题位置】`src/index.ts:3915-3922`（telegramService.broadcast）、`:4116-4127`（interactive.broadcast）；对照 `:4491-4504` 工具版已示范逐目标隔离
【问题等级】优化建议
【安全优化方案】每目标 try/catch + 结果聚合（返回追加 failures 字段，向后兼容）。
【是否破坏性改动】无破坏
【回归验证方式】模拟单 chat 失败，其余 chat 均收到。

### RH-8.【优化建议】`/sessionlog` 用原始 sessionId 拼文件名 —— 特殊字符致最后一步上传失败

【问题位置】`src/index.ts:3604`（对照 `:2618` 的正确写法 `session-${id.slice(0,16)}.zip`）
【问题等级】优化建议
【安全优化方案】复用消毒形式：`session-${sessionId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 32)}.zip`。
【是否破坏性改动】无破坏
【回归验证方式】正常 id 出包不变；特殊字符 id 不再上传失败。

### RH-9.【优化建议】契约声明的扩展缝 `TelegramExtension.onUserText` 从未被接线

【问题位置】`src/index.ts:4194`（onUserText 处理器）；契约 `src/extensions/types.ts:86`
【问题等级】优化建议（对外契约与实现不符）
【Bug成因】types.ts 明文承诺该缝，分发端从未遍历 extensions 调用；第三方扩展按文档实现将静默失效。
【安全优化方案】处理器开头插入 `for (const ext of extensions) { if (ext.onUserText?.(chatId, text, buildExtensionHost()) === true) return; }`（现无内置消费者，纯增量接线）。
【是否破坏性改动】无破坏
【回归验证方式】注册 `onUserText: () => true` 测试扩展，文本被消费不再建 turn。

### RH-10.【优化建议】压缩审批卡两枚按钮动作完全相同（复制粘贴残迹）

【问题位置】`src/index.ts:4040-4044`（第 1、3 枚按钮同 mint `compact-auto`；compaction-watch.ts:134-139 无第三种分支）
【问题等级】优化建议
【安全优化方案】删除第三枚按钮；或为其实现独立语义（approve 后立即 resume）。
【是否破坏性改动】无破坏
【回归验证方式】审批卡只剩两枚按钮，点击行为与文案一致。

### RH-11.【优化建议】`/telegram disallow` 缺 isInteger 校验 —— NaN 输入报假成功

【问题位置】`src/index.ts:4357-4362`（对照 `:4348-4349` allow 分支有校验）
【问题等级】优化建议
【Bug成因】`Number("abc")=NaN`，`filter(id => id !== NaN)` 恒真，照样 writeConfig 重写盘 + 返回 "Disallowed chat NaN."。
【安全优化方案】补 `if (!Number.isInteger(chatId)) return failCmd("chatId must be an integer");`，过滤前后长度一致时跳过 writeConfig。
【是否破坏性改动】无破坏
【回归验证方式】`disallow abc` 报错；真实 id 行为不变。

> 队列F2同轮排除的误报区（已核实干净）：dispatchBarButton 全部分支、媒体入站三路兜底、工具注册五件套 schema 一致、事件订阅 disposer 纪律、menucheck/settings*/credential*/answer/cancel/history/fork/use/archive/steer 命令实现、TokenRegistry 消费语义、分页 case 下游 clamp。

---

## 十、队列C：上轮🟠风险 10-18 复核裁决（17 仍存在 + 1 已修复）

| # | 风险项 | 裁决 | 现行等级 |
|---|---|---|---|
| A1 | 扩展缝 stopLiveFeed 不在 ExtensionHost 字面量 | **仍存在**（`index.ts:371-413` 无该键、`openclaw.ts:382` 动态赋值）；经查 cordis 服务重提供按 fiber uid epoch 重载 inject 依赖方，"永久失效"被框架缓解为重载间隙窗口 | 一般（自严重降级） |
| A2 | applyConfig 先内存后写盘 | **仍存在**（`index.ts:380-387`） | 一般 |
| A3 | 顶层 readConfig()+findWorkspaceRoot×3 副作用 | **仍存在**（`index.ts:206-210`；`config.ts:460-462` 坏 JSON 抛 ConfigError 使 import 失败） | 一般 |
| A4 | re-apply 新旧 transport 并行轮询窗口 | **仍存在**（teardownMount `:235` void stop + apply `:4326` void startWatching）；transport 代际守卫（`transport.ts:203-212`）+409 静默退避（`:259-268`）缓解 | 一般 |
| A5 | openclaw 占位符孤儿窗口 | **仍存在**（`openclaw.ts:528-557` 守卫弃 id、`:572-604` 不移交 previous.sending、`:388-393`） | 一般 |
| A6 | turn/end 最终答案投递失败无降级 | **仍存在·升级严重**（主审已复核：`:678` answers 已删、`.catch` 仅 console.error（`:694-708`）、bridge 核心 reminder 因 consumer 注册被抑制、inbound 未答 → 用户零产出零提示） | **严重** |
| A7 | teardown 用已停 transport 删 bar-carrier；telegramService 从不复位 | **仍存在**（`index.ts:234-241`；仅 `:632/:3909` 两处赋值） | 一般 |
| B8 | typing keepalive 长回合误杀 | **仍存在**（`index.ts:597-600` rearmCount>limit 先判；预算仅 turn 边界重置 `:3993-3994`；>40min 回合被误杀） | 一般 |
| B9 | model-select 悬空绑定被当成功 | **已修复/不成立**（createSessionForChat `:813-819` 有 liveness 守卫；持久化仅 res.ok `:2095-2097`）。残余竞态属优化建议 | — |
| B10 | resumeSession/stop 缺省 agents[0] | **仍存在**（`sessions.ts:719,1150-1153`；`presets.ts:129`）；index 主路径已先守卫 agentId，暴露面收窄 | 一般 |
| B11 | 三处无超时 await | **仍存在**（`compact.ts:18-19` controller 从不 abort、`commands.ts:42` 裸 controller、`llm.ts:144` 未传 signal——接口 `:57-59` 本支持） | 一般 |
| B12 | watchtoggle check-then-act | **仍存在**（`index.ts:2858-2860`）；transport start/stop 幂等（`transport.ts:204,290`）兜底 | 优化建议（降级） |
| B13 | selectAgentPreset 畸形 agent 同步抛 + fork 孤儿 | **仍存在**（`presets.ts:72` 无 ?. 守卫对照 `:102` 有；`:127-132,:151-153` fork 残留——与 D-3 同源） | 一般 |
| B14 | dispatchPhotos 部分失败不释放附件 + deleteSession 绕过记账 | **仍存在**（`index.ts:3666-3674` 循环内 return；`sessions.ts:981-987` 直连 dispose vs `:1037,:1130-1133` 记账路径） | 一般 |
| B15 | 增量缓存"同长度换数组"盲区 | **仍存在**（`todos.ts:49-51`、`status.ts:227-228`） | 优化建议 |
| B16 | downloads DSH_HOME 未设不探测默认 home | **仍存在**（`downloads.ts:32-43` 对照 `mode.ts:19-21`；另见 RG-3 的空串问题） | 一般 |
| B17 | history-older beforeSeq 缺失当有效游标 | **仍存在**（`index.ts:2332-2334`；`sessions.ts:599-601` cutoff=0 剪空整页；当前 mint `:1210` 恒带键，防御缺口） | 优化建议 |
| B18 | cardLoad 超时后底层 load 空跑无去重 | **仍存在**（`index.ts:669-689` Promise.race 无 signal/无 in-flight 表） | 优化建议 |

### RC-A6.【严重】turn/end 最终答案投递失败无任何降级 —— 用户零产出零提示（主审复核属实）

【问题位置】`src/extensions/openclaw.ts:678`（`answers.delete(chatId)` 先行）、`:694-708`（`.catch` 仅 `console.error("[dsh-telegram] openclaw-final-answer FAILED", …)`）；`src/harness/bridge.ts:504`（核心 reminder 因 assistant consumer 注册被抑制）
【问题等级】严重
【Bug成因】turn/end 时三重保障同时失效：最终答案已从 answers 删除、inbound 无回复、bridge 提醒通道被 consumer 抑制；唯一投递路径 host.send 失败后仅打日志，无重试、无降级通知、inbound 保持未答。
【风险影响】网络抖动/429 窗口内完成的回合，用户在 Telegram 侧看不到任何产出，也无"答案投递失败"提示；agent 侧认为回合已完成。
【安全优化方案】catch 内无损降级：
```ts
.catch((err) => {
  console.error("[dsh-telegram] openclaw-final-answer FAILED", …);
  void host.send(chatId, "⚠️ Final answer delivery failed — ask the agent to repeat (e.g. send any message).", { parse_mode: "HTML" }).catch(() => {});
});
```
并保留 inbound pending（不 markInboundReplied），使下一条用户消息可触发重新投递路径。
【是否破坏性改动】无破坏（仅在既有失败分支追加通知）
【回归验证方式】mock host.send 首次抛错：断言收到降级提示且 inbound 未被标记已答；正常路径行为不变。

### RC-A2.【一般】host.applyConfig 先改内存后写盘

【问题位置】`src/index.ts:380-387`
【问题等级】一般
【Bug成因】writeConfig 抛错（只读盘/权限）时运行态已生效而磁盘未变——重启后配置回滚，且异常裸抛进扩展回调。
【安全优化方案】先写盘成功再提交内存（`const next = …; writeConfig(root, next); state.config = next; applyConfigLive(changed);`），或失败回滚内存并回报。
【是否破坏性改动】无破坏（成功路径顺序不变，仅失败语义更正确）
【回归验证方式】注入只读盘失败，断言运行态未变且收到错误提示。

### RC-A3.【一般】模块加载期顶层副作用

【问题位置】`src/index.ts:206-210`（顶层 `readConfig()`；`config.ts:460-462` 坏 JSON 抛 ConfigError）+ findWorkspaceRoot 连算多次
【问题等级】一般
【Bug成因】`.pi/telegram.json` 坏 JSON 会让插件 import 直接失败（不可诊断降级）；顶层重复计算。
【安全优化方案】全部惰性化/挪入 apply()（首次访问时读取并缓存；坏 JSON 走 DEFAULT_CONFIG + 一次性错误日志）。
【是否破坏性改动】无破坏（好配置行为不变）
【回归验证方式】坏 JSON 配置下插件应能挂载并告警；好配置全量回归。

### RC-A5.【一般】openclaw 占位符孤儿窗口（"⚙️ Working…" 残骸家族）

【问题位置】`src/extensions/openclaw.ts:528-557`（守卫弃 messageId）、`:572-604`（turn/start 不移交 previous.sending）、`:388-393`（teardown chats.clear() 弃在途草稿）
【问题等级】一般
【安全优化方案】turn/start 或 teardown 时把 `previous.sending` 移交到孤儿列表，在 turn/end 统一删除（或移交新草稿继续跟踪）。
【是否破坏性改动】无破坏
【回归验证方式】模拟 sending 在途时新 turn/start，断言旧占位符最终被删除。

### RC-B8.【一般】typing keepalive 长回合误杀（>40min 单回合）

【问题位置】`src/index.ts:597-600`（`rearmCount > rearmLimit` 先于 agentRunning 判断）、预算仅 turn 边界重置（`:3993-3994`）
【问题等级】一般
【Bug成因】注释自称"live agent 状态是权威的"，实现却让预算先判——单一超长 turn 耗尽 3×10min 预算后即使 agent 仍在跑 typing 也停。
【安全优化方案】`turnStillRunning`（runningTurns.has）为真时清零预算再放行：
```ts
if (runningTurns.has(chatId)) { typingRearms.set(chatId, 0); return true; }
```
【是否破坏性改动】无破坏（仅放宽误杀场景）
【回归验证方式】现有 "typing keep-alive renews while the turn is still running after 10 minutes" 测试 + 模拟 45min 回合不断 typing。

### RC-B10/B11/B13/B14/B16【一般·合并条目】

- **B10** resumeSession/stop 缺省取 `agents.list()[0]`（`sessions.ts:719,1150-1153`；`presets.ts:129`）：多聊天下可能拿到/误杀别的聊天的回合。无损方案：缺省时 fail 并提示先 `/use`。
- **B11** 三处无超时 await（`compact.ts:18-19` AbortController 从不 abort、`commands.ts:42` 裸 new、`llm.ts:144` discoverModels 未传 signal——接口本身支持）：卡死即挂起命令处理。无损方案：统一 `withFsTimeout`/`AbortSignal.timeout` 模式。
- **B13** selectAgentPreset `:72` 对畸形 agent 同步抛（对照 `:102` 有守卫）+ fork 失败孤儿（与 D-3 同源同修）。
- **B14** dispatchPhotos `:3666-3674` 部分失败不释放已存附件（循环内 return）；deleteSession `:981-987` 直连 agent.dispose 绕过 SessionLifecycle.handles 记账。无损方案：失败路径补释放；delete 收敛走 close() 主干。
- **B16** downloads.ts `:32-43` DSH_HOME 未设时不探测 `~/.dsh` 默认 home（对照 mode.ts dshHome 兜底；叠加 RG-3 空串问题一并修）。

【是否破坏性改动】均无破坏　【回归验证方式】各对应适配器测试 + 注入异常路径手测。

### RC-B12/B15/B17/B18【优化建议·合并条目】

- **B12** watchtoggle check-then-act（`index.ts:2858-2860`）：transport start/stop 幂等已兜底双循环，降级为优化建议——建议加 in-flight 标记消除窗口。
- **B15** 增量缓存"同长度换数组"盲区（`todos.ts:49-51`、`status.ts:227-228` scannedEnd===end 即命中）：建议缓存键加入内容指纹（长度+末事件 seq）。
- **B17** history-older beforeSeq 缺失被 `Number("")===0` 当有效游标（`index.ts:2332-2334`；`sessions.ts:599-601` cutoff=0 剪空整页）：建议 payload 缺键时按 undefined 处理（当前 mint 恒带键，属防御加固）。
- **B18** cardLoad 超时后底层 load 继续空跑无去重（`index.ts:669-689`）：建议 in-flight Map 按 key 去重共享同一 promise。

---

## 十一、队列E：telegram 层 + extensions + bridge 新鲜发现 —— 主审已抽查复核

### RE-1.【一般（偏严重）】goal objective 未转义直接嵌入 HTML 消息（4 处）—— 含 `<>&` 的目标使进度卡/回执全链路失败

【问题位置】`src/telegram/goal-progress.ts:215`（`draft.objective.slice(0, 60)` 裸拼；`:218` currentTool 同）、`src/extensions/openclaw.ts:406`、`:638`、`src/telegram/turn-receipt.ts:36`——均以 `parse_mode:"HTML"` 发送/编辑（主审已复核 ：215 原文与该文件无 escapeHtml 引用）
【问题等级】一般（偏严重）
【Bug成因】objective 来自 `/goal` 用户自由文本原样透传；含 `<`/`>`/`&` 时 Telegram 返回 400 → goal-progress `:251-254` 走 `running.delete(chatId)`，进度卡彻底消失；含 `<b>` 时被当标记渲染（用户内容注入卡片标记）。
【安全优化方案】4 处统一 `escapeHtml(truncate(objective, N))` 后拼入（goal-progress.ts 可导入 ./html.js）：
```ts
lines.push(`\u{1F4CA} ${escapeHtml(truncate(draft.objective, 60))}`);
```
【是否破坏性改动】无破坏（纯显示层转义）
【回归验证方式】`/goal fix a < b & c > d` 触发 turn 进度卡正常显示原文；`/goal <b>x</b>` 显示字面量不加粗。

### RE-2.【一般】splitText 重开标签丢失属性：`<a href>` 跨切分点重开为裸 `<a>` → Telegram 400，长回复后半段丢失

【问题位置】`src/telegram/html.ts:111-113`（`reopenFor` 用 `<${name}>` 重放标签名，丢弃 raw 属性）
【问题等级】一般
【Bug成因】>4096 的回复经 splitText 切分，切点落在链接文本内时第二段以裸 `<a>` 开头——Telegram 要求 `<a>` 必须带 href → 400 且非 retryable（queue.ts:43），该段及之后全部分段发送失败。
【安全优化方案】openStackFor 收集 `ParsedTag.raw`（结构体已有该字段），reopenFor 重放原始开标签 `stack.map((t) => t.raw).join("")`。
【是否破坏性改动】无破坏
【回归验证方式】5000 字符回复在第 4000 字符附近放链接，两段均成功且链接可点。

### RE-3.【一般·安全】`/config get` 明文回显 `media.transcribe.apiKey` 到 Telegram 云端聊天记录

【问题位置】`src/index.ts:3232`（主审已复核原文）、`:4375`；`src/config.ts:519-527`（getConfigPath 无敏感键概念）
【问题等级】一般（安全：秘密泄露）
【Bug成因】allowlist 只约束"谁能发起"，不约束消息落点：Telegram 云端聊天历史是长期第三方托管存储（多端同步、可转发/导出、超 48h 不可删）。
【风险影响】密钥进入聊天记录后无法撤回；聊天账号/历史泄露即上游 API key 泄露。
【安全优化方案】输出前按路径后缀掩码：
```ts
const SECRET_RE = /(api[-_]?key|token|secret|password)$/i;
const shown = SECRET_RE.test(path) ? `***${String(value).slice(-4)}` : JSON.stringify(value);
```
写路径不受影响。【是否破坏性改动】无破坏（仅显示掩码）
【回归验证方式】`/config get media.transcribe.apiKey` 输出 `***ab12`；普通键仍输出原值。

### RE-4.【一般】sendTextLane 多段发送遇 429/5xx 整体重试 → 重复消息

【问题位置】`src/telegram/transport.ts:403-419`（fn 内 for 循环发全部 parts）+ `src/telegram/queue.ts:121-131`（对 fn 整体重试）
【问题等级】一般
【Bug成因】第 k 段（k>1）遇 429/5xx 时 queue 从第 0 段重发整个 fn，已送达的 0..k-1 段重复出现（最多 retryAttempts 次）。
【风险影响】限流高发期用户收到 2-4 份重复前几段；额外消耗速率预算加剧限流。
【安全优化方案】"已发送段数"放进 fn 闭包实现续发而非重发：`let sent = 0; for (let index = sent; …) { …; sent = index + 1; }`（queue 无需改动）。
【是否破坏性改动】无破坏
【回归验证方式】注入第 2 段首次抛 429：断言 sendMessage 共调 3 次（段1×1、段2×2）且消息序完整。

### RE-5.【一般】renderInline 局部变量遮蔽递归深度参数 —— MAX_INLINE_DEPTH 防护对嵌套链接失效，可致监听器内未捕获 RangeError

【问题位置】`src/telegram/markdown.ts:227`（`let depth = 0` 括号计数器遮蔽 `:205` 的递归深度参数）、`:244`（`renderInline(label, depth + 1)` 实际传括号深度≈1-2）（主审已复核原文）
【问题等级】一般（可升级：未捕获异常路径）
【Bug成因】防护注释自述针对深层嵌套输入，但 `[a[b](u)](v)` 型嵌套永不触发 depth>32；病态输入可致 RangeError，而 markdownToHtml 在 bridge.ts:466/openclaw.ts:686 事件监听器内同步调用。
【安全优化方案】重命名局部变量为 `parenDepth` 并让 `:244` 传真实外层递归深度。
【是否破坏性改动】无破坏
【回归验证方式】单测：5 万层嵌套输入修复前抛 RangeError、修复后返回转义降级文本；正常嵌套渲染不变。

### RE-6.【一般】goal-progress sendCard 失败回调按 chatId 删条目未校验 draft 身份 —— 竞态误删新 turn 状态

【问题位置】`src/telegram/goal-progress.ts:250-255`
【问题等级】一般
【Bug成因】turn A 的 send 在超时窗口内失败时，若 turn B 已 set 新 draft，A 的失败回调把 B 的 draft 删除（对照同项目 openclaw.ts:536/543 均有身份校验，此处遗漏）→ B 无进度卡、无 receipt、无完成通知且无日志。
【安全优化方案】`if (sent !== true && this.running.get(chatId) === draft) { … }`
【是否破坏性改动】无破坏
【回归验证方式】单测：ops.send 挂起期间触发第二次 turn/start，断言第二个 draft 存活且产出 receipt。

### RE-7.【一般】editTextLane 无长度守卫 —— >4096 的卡片编辑必先吃一次 400 再降级重发

【问题位置】`src/telegram/transport.ts:436-459`（editMessageText 直接发 text，对比 `:401` sendTextLane 有 splitText）；触发链 `index.ts:1207` History 卡（最坏约 7k 字符）
【问题等级】一般
【风险影响】功能可自愈但每次打开长 History 卡必产生一次注定失败的编辑（日志噪音）+ 卡片 message_id 抖动。
【安全优化方案】编辑前守卫：`if (text.length > this.maxMessageLength) { …log…; return false; }`（false 与"消息已删"同语义，调用方已有重发降级）。
【是否破坏性改动】无破坏
【回归验证方式】editText 传 5000 字符断言不发 API 直接 false；ephemeral.replace 仍能收到新卡。

### RE-8.【一般】status-panel 编辑失败且 createIfMissing=false 时陈旧 panel 永不清理

【问题位置】`src/telegram/status-panel.ts:35-42`
【问题等级】一般
【Bug成因】状态卡消息被用户手动删除后，live 刷新对死 id 编辑失败即 return，panels 条目永留 → 之后每次刷新重复打同一个死 id，直到用户手动点 Status 按钮才重建。对比 ephemeral.replace 有"edit 失败→清状态→重发"自愈，此处缺失。
【安全优化方案】编辑失败即 `this.panels.delete(chatId);`（死 id 不复用）。
【是否破坏性改动】无破坏
【回归验证方式】删消息→等 live 刷新→点 Status：修复后每次都能重建。

### RE-9.【一般】keyboard.ts callback_data 按 UTF-16 码元截断：非 ASCII id 超 64 **字节** → 整卡 400 或静默改错目标 id

【问题位置】`src/telegram/keyboard.ts:287`（`` `s:${id}`.slice(0, 64) ``）、`:324,:382,:387-394,:410,:437,:444-446` 同模式；Bot API 限制是 64 字节
【问题等级】一般
【Bug成因】(a) CJK/emoji id 按码元截断后实际字节数超限，sendMessage 带 reply_markup 整体 400；(b) 截断后回调解析出错误 id。同文件 `:459` 已有正确范式（encodedCallback 按字节裁剪+百分号编码），此处不一致。
【安全优化方案】统一改走 `encodedCallback("s:", item.id)`（解析侧 decodeCallbackValue 已有容错，旧格式按钮兜底为原值）。
【是否破坏性改动】极小兼容改动
【回归验证方式】单测断言每个 callback_data 的 TextEncoder 字节长 ≤64；端到端点按 Use/Rename 正确路由。

### RE-10.【一般】bridge touch() 独占驱逐静默丢弃旧属主聊天的未答复 inbound（yellow-3 重构引入的新行为）

【问题位置】`src/harness/bridge.ts:158-159`
【问题等级】一般
【Bug成因】反向索引重构新增"一个 agent 只属一个聊天"强制驱逐：聊天 A 与 agent X 绑定且有未答复 inbound 时，用户在聊天 B 显式切换到 X → A 的整个 ChatState（含 inbound/reminded）被删除，无通知无降级；A 的进行中 turn 事件从此改道 B。
【风险影响】A 的用户输入被吞（无回复、无 reminder、无错误提示），跨聊天事件改道。
【安全优化方案】驱逐前给旧属主留痕：prev.inbound 未答复时置 `noReply = true`（或经 transport 发一条"该会话已切换到其他聊天"提示）再删除。
【是否破坏性改动】极小兼容改动
【回归验证方式】双聊天：A 长 turn 中 B 切换同会话 → A 收到提示（或不再误发 reminder）且后续事件只进 B。

### RE-11.【优化建议】GFM 表格 `\|` 与行内代码管道被错误分列；超出表头列数的单元格被静默丢弃

【问题位置】`src/telegram/markdown.ts:146`（split("|") 不处理转义/行内代码）、`:180`（多余列丢弃）
【安全优化方案】split 前 `\|` 换占位符、split 后还原；溢出单元格保留（并入末列或追加行）。【是否破坏性改动】无破坏
【回归验证方式】单测 `| a \| b | c |` 与宽行用例。

### RE-12.【优化建议】群组内 `/command@BotName` 不被识别为命令，落入 agent 收件箱

【问题位置】`src/telegram/router.ts:24`（COMMAND_RE 字符类不含 `@`）
【安全优化方案】`/^\/([a-zA-Z0-9_]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/` 捕获后剥离 @ 后缀（严格模式可校验 botname）。
【是否破坏性改动】无破坏
【回归验证方式】`/status@MyBot` 走 onCommand("status")；私聊行为不变。

> 队列E同轮排除的误报区（已核实干净）：ephemeral.ts（replace 失败旧 id 经 GrammyError 分支自愈）、safe.ts（现有调用点全为 async 闭包）、todos-card.ts、tokens.ts、trajectory.ts（全输出经 escapeHtml）、queue.ts（takeSlot 无 await 窗口不超发）、workspace.ts、extensions/types.ts、extensions/reasoning.ts；bridge yellow-3 重构专项除 RE-10 外未发现新问题。

---

## 十二、最终统计与修复优先级路线图

### 统计（全部发现去重后）

| 级别 | 数量 | 代表项 |
|---|---|---|
| 🔴 致命 | 0 | — |
| 🟠 严重 | 4 | A-1 自授权门、B-7r 浏览无根约束、D-1 deleteSession 路径注入、RC-A6 最终答案投递失败无降级 |
| 🟡 一般 | 33 | RH-1 配置空格折叠、RE-1 objective 未转义、RE-9 callback_data 字节截断、RF-1 token 重放、RH-3 /todo 失效、RC-A2~A5/A7/B8/B10/B11/B13/B14/B16、RE-2~RE-8、RG-1~RG-4、B-2r/B-4r/B-5r、性能类 B-1/B-3/B-6/B-7/B-8 |
| 🔵 优化建议 | 25+ | R3-1~R3-6、RA-2~RA-4、RF-5/RF-6、RG-5/RG-6、RH-7~RH-11、RE-11/RE-12、RC-B9残余/B12/B15/B17/B18、A-2 等 |

（既往🟠复核：17 仍存在 + 1 已修复；既往🔵复核：8 已修复、4 仍存在、其余部分缓解或残留微瑕。）

### 建议修复顺序（每步独立可回滚，全量 416 测试护航）

1. **P0 安全一组**（复合放大，建议同一批评审）：A-1 selfAllow 配置门 → B-7r browseRoots 可选白名单 → RE-3 密钥掩码 → D-1 deleteSession 入口消毒 → RF-1 token 绑定 chatId。
2. **P1 数据正确性/静默丢失**：RH-1 配置空格折叠 → RE-1 objective 转义（4处）→ RE-2 splitText raw 重放 → RC-A6 投递失败降级 → RF-2 uiSend 永不抛 → RF-3 value ?? null。
3. **P1 功能失效**：RH-3 /todo 别名 → RH-4 工作区首项上移 → RH-5 队列卡会话错位 → RE-9 callback_data 字节编码 → RG-1 截断提示 → RG-3 dshHome 空串。
4. **P2 竞态/生命周期**：RE-5 递归深度遮蔽 → RE-6 draft 身份校验 → RH-6 bar 载体世代号 → B-4r pendingInputs Map 化 → B-5r dispatchToken agentId 收口 → RE-10 驱逐留痕 → RC-A2/A3/A4/A5/A7。
5. **P3 性能与健壮性**：B-1 刷新防抖 → B-3/B-6 并行化 → B-7 缝缓存+Buffer.concat → RE-4 续发 → RE-7/RE-8 守卫 → B-11 三处超时 → B-8 typing 权威优先。
6. **P4 工程质量**：R3-1~R3-6、RA-2~RA-4、RH-7~RH-11、RE-11/RE-12 及其余优化建议随手清理。

### 结论

- 本轮多维度轮训（记忆复核 + 全量新鲜扫描 + 未提交重构等价性专审）共确认 **4 条严重、33 条一般、25+ 条优化建议**，全部附无损兼容修复片段与回归验证方式；**未修改任何项目源码**。
- 项目整体健康度高：分层边界清晰、416 测试全绿、既往 8🔴 修复全部验证在位、fire-and-forget 纪律良好。主要风险集中在①信任模型（自授权×无根浏览×明文密钥的复合面）、②HTML/字节边界（转义遗漏、callback_data 字节限制、splitText 属性丢失）、③热重载生命周期缝隙。
- 上轮遗留清理成绩显著：18🟠中 1 项确认已修复、多项降级；12🔵中 8 项已修复；🟡死代码清单全部落地。

*（本报告由只读审计流程生成；除本文件外未写入任何项目文件。完）*

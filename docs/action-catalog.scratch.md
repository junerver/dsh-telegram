# Action Catalog (scratch) — dispatchCallback / dispatchBarButton / dispatchCommand

> ⚠️ Superseded (2026-08-24): dispatch has moved to `src/core/dispatch.ts`; the line ranges below are stale. Kept as scratch history.

Source: `src/index.ts` (~4487 lines). Line ranges are exact case-body spans.

## 0. Dispatch surfaces (the refactor must know there are FOUR)

| Dispatcher | Lines | Input | Entry side effects |
|---|---|---|---|
| `dispatchToken` | 1928–2381 | token payload (`t:` callbacks) | none; checks `extensionForCallback(action)` first (1930) |
| `dispatchCallback` | 2382–2871 | raw `callback_data` | checks `extensionForCallback` (2383); `t:`→`dispatchToken` w/ take/restore-retry (2390–2416); prefix protocols `ap:` `qu:` `s:` `w:` `q:` `mo:` `set:` `h:` `p:` (2417–2641); plain actions via `CALLBACK_RE` (2643+) |
| `dispatchBarButton` | 2872–2937 | reply-bar label | `cardOrigins.set(chatId, "bar")` (2874); checks `extensionForBar` (2875) |
| `dispatchCommand` | 2938–3588 | `/cmd args` | `cardOrigins.set(chatId, "menu")` (2946); checks `extensionForCommand` (2939); defines local `send(text, ok)` = `uiSend(chatId, ok ? plain(text) : ❌plain(text), HTML)` + log (2949–2953) |

`dispatchCallback`/`dispatchBarButton` send via `uiSend(..., {parse_mode:"HTML"})` with inline `❌` prefix; `dispatchCommand` uses its `send()` wrapper (same rendered output). `new` uses `sendWithLiveBar` instead.

---

## 1. Core actions: new, compact, abort, stop

### `new` — VARIANT (3 behaviors)
| Origin | Lines | Behavior |
|---|---|---|
| callback `new` | 2739–2740 | `openNewSessionCard(chatId)` — card opener only |
| callback `new-default` | 2741–2748 | `createSessionForChat(chatId)` → `bindCreatedSession(chatId, agentId)` → `sendWithLiveBar`: ok+bound `✨ {text}`; ok+!bound `❌ Session created but the chat binding is not live yet — send any message to rebind.`; !ok `❌ {text}` |
| bar `NEW_BTN` | 2883–2890 | **verbatim identical** to callback `new-default` |
| command `new` | 3058–3063 | same create+bind, but `send()`: ok+bound → plain `{text}` (**no `✨`**); ok+!bound → `Session created but the chat binding is not live yet — send any message to rebind.` (**no `❌`**, sent as ok); `uiSend` not `sendWithLiveBar` (no bar refresh) |

### `compact` — IDENTICAL-ACROSS-ORIGINS
| Origin | Lines | Behavior |
|---|---|---|
| callback | 2749–2752 | `compactCurrent(requireCtx(), boundAgentId(chatId))` → `uiSend(ok ? plain : ❌plain, HTML)` |
| bar `COMPACT_BTN` | 2891–2895 | **verbatim identical** |
| command | 3064–3067 | same call, via `send(res.text, res.ok)` — rendered output equivalent |

(Token-only neighbors: `compact-auto` 2336 / `compact-manual` 2341 / `compact-skip` 2346 — compactionWatcher approve/snooze prompts; not the `/compact` action.)

### `abort` — VARIANT (core identical; post-action navigation differs)
| Origin | Lines | No-agent branch | Body | After |
|---|---|---|---|---|
| callback `abort`/`stop` | 2678–2690 | `❌ No live agent in this session — Abort only stops this chat's current turn.` | `sessionLifecycle.stop(requireCtx(), agentId)` + `abortChatLoops(chatId)` + `uiSend(ok?plain:❌plain)` | `openMenuAt(chatId, menuPageIndex.get(chatId) ?? 0)` |
| bar `ABORT_BTN`/`STOP_BTN` | 2920–2932 | same message | **verbatim identical** body | plain `return` (no navigation) |
| command `abort` | 3073–3082 | same message via `send(..., false)` | same stop+`abortChatLoops`+send | plain `return` |

Callback shares one case body for `abort`+`stop`; bar shares one body for both buttons.

### `stop` — VARIANT (semantically different per origin)
- callback (2678–2690) & bar (2920–2932): `stop` = **abort semantics** (`sessionLifecycle.stop`, no unbind, no close).
- command `stop` (3084–3095): `await sessionLifecycle.close(agentId, ctx)` + `abortChatLoops(chatId)` + **`state.bridge?.bindAgent(chatId, undefined)` (unbind — the only unbind among the three)**; success text `{text} — send any message to start a new session.`; no-agent text `❌ No live agent in this session.` (shorter than abort's).
- (Extra variant outside the three: callback prefix `s:<id>:stop` 2482–2487 — `sessionLifecycle.stop` + `abortChatLoops` + `openSessionDetailCard(chatId, id)`.)

---

## 2. Card openers

### IDENTICAL-ACROSS-ORIGINS (single registry entry safe)

| Action | Callback | Bar | Command | Call |
|---|---|---|---|---|
| `sessions` | 2704–2705 | 2902–2903 | 3096–3097 | `openSessionsCard(chatId, lastProjectKey(chatId))` |
| `models` | 2700–2701 | 2896–2897 | 3069–3070 | `openModelsCard(chatId)` |
| `status` | 2737–2738 | 2904–2905 | 3071–3072 | `openStatusPanel(chatId)` |
| `queue` | 2727–2728 | 2906–2907 | 3293–3294 | `openQueueCard(chatId)` |
| `todos` | 2781–2782 | 2908–2909 | 3116–3117 | `openTodosCard(chatId)` ⚠️ `TELEGRAM_COMMANDS` advertises `/todo` (2840) but only `todos` is cased — `/todo` falls to default |
| `goals` | 2779–2780 | 2910–2911 | 3114–3115 | `openGoalsCard(chatId)` |
| `presets` | 2787–2788 | 2912–2913 | 3122–3123 | `openPresetsCard(chatId)` |
| `plugins` | 2702–2703 | 2898–2899 | 3124–3125 | `openPluginsCard(chatId)` |
| `menu` | — (navigation via `back`/`more`/`prev` 2660–2675) | 2881–2882 | 2982–2983 | `openMenuAt(chatId, 0)` |
| `workspaces` | 2777–2778 | — | 3109–3110 | `openWorkspacesCard(chatId)` |
| `skills` | 2783–2784 | — | 3118–3119 | `openSkillsCard(chatId)` |
| `jobs` | 2795–2796 | — | 3132–3133 | `openJobsCard(chatId)` |
| `host` | 2793–2794 | — | 3130–3131 | `openHostCard(chatId)` |
| `mode` | 2725–2726 | 2900–2901 | — (falls to default → agent `executeCommand` / `Unknown command /mode — try /help.`) | `openModeCard(chatId)` |

All one-liners; where present in multiple origins the call is verbatim identical. `mode` has no command variant (gap, not a conflict).

### VARIANT / single-origin

| Action | Origins | Details |
|---|---|---|
| `project` | callback 2698–2699; command 3111–3113 | callback: `openProjectCard(chatId)`. command: **args non-empty → `applyProjectPath(chatId, args.trim())`** (mutation), else `openProjectCard(chatId)`. No bar. |
| `workspaces/project` token neighbors | `project-open` 1939 / `project-up` 1943 / `project-select` 1945 (→`applyProjectPath`) | token-only pagination/selection |
| bar toggle | callback `bartoggle` 2695–2697; `collapsebar` 2691 / `returnbar` 2693; bar `COLLAPSE_BTN` 2916 / `RETURN_BTN` 2918; command `bar` 3098–3108 | callback bartoggle: `setBarCollapsed(chatId, !collapsed)` **then `openMenuAt(current page)`**; collapsebar/returnbar: bare `setBarCollapsed(true/false)` ≡ bar buttons verbatim. command: parses `on`/`off`/toggle from args, `setBarCollapsed`, then text reply `Bar hidden — use /bar or Menu → 💡 显示 Bar to restore.` / `Bar shown.` |
| `reasoning`/`thinking` | bar `THINKING_BTN` 2914–2915; token `model-thinking` 2007–2008 | bar: `return dispatchBarButton(chatId, REASONING_BTN)` — alias recursion; **`REASONING_BTN` has no case** → only fires if an extension registered that label, else no-op (default return 2933). Real reasoning UI is token `model-thinking` → `openModelThinkingCard(chatId, provider, model)` (per-model effort picker; `model-effort` 2009 applies it). No callback plain action, no command. |
| `feedback` | **token-only** 2351–2368 | `feedback` 2351–2358: `putFeedback(ctx, sessionId, messageId, rating positive\|negative)` → uiSend, no card nav. `feedback-list` 2359–2360: `openFeedbackListCard(chatId, sessionId)`. `feedback-delete` 2361–2368: `deleteFeedback(..., ifVersion)` → uiSend → reopen list. Absent from all three entry dispatchers. |
| `cancel` | **command-only** 3002–3016 | clears first matching pending state: `pendingPresetCopy`→`Preset copy cancelled.` / `pendingMkdir`→`New-folder cancelled.` / `pendingPluginAdd`→`Plugin add cancelled.` / else `Nothing to cancel.` (Token `*-cancel` confirm actions are separate flows, not this.) |
| `help` | **command-only** 2964–2981 | static multi-line command list via `send()`; no card. |

---

## 3. Classification summary

**IDENTICAL-ACROSS-ORIGINS (15):** compact, sessions, models, status, queue, todos, goals, presets, plugins, menu (bar+cmd), mode (cb+bar), workspaces (cb+cmd), skills, jobs, host.
→ Safe single registry entries; command origin differs only by the `send()` wrapper (same rendered output) and entry-level `cardOrigins` value.

**VARIANT (9):**
- `new` — 3 behaviors: card opener (cb `new`) / create+`sendWithLiveBar`+`✨` (cb `new-default` ≡ bar) / create+plain send (cmd).
- `abort` — same core; only post-navigation differs (cb → `openMenuAt`; bar/cmd → none).
- `stop` — **semantic split**: cb/bar = abort (`sessionLifecycle.stop`); cmd = close session + unbind + different texts. Registry needs two actions or an origin branch.
- `project` — cmd has arg-driven `applyProjectPath` mutation path.
- bar toggle — cb toggle reopens menu; bar buttons bare; cmd parses args + text reply.
- `reasoning/thinking` — bar label is alias to (extension-owned) `REASONING_BTN`; real UI is token `model-thinking`.
- `feedback` — token-only (3 sub-actions).
- `cancel`, `help` — command-only.

**Cross-cutting for the registry refactor:**
1. There is a **4th dispatch surface** (`dispatchToken`, 1928–2381): all `t:` card buttons — confirm flows, `model-select`/`model-effort`, goal ops, subagent ops, preset ops, plugin lifecycle, pagination. The registry must cover token actions too, not just the three entry points.
2. Entry-level origin marker: bar sets `cardOrigins="bar"`, command sets `"menu"`, callback leaves it; `close` (2650) deletes it, `back` (2660–2671) branches on it (`bar` → clear ephemeral; else `openMenuAt(last page)`). Registry entries need an implicit origin context, not per-action sets.
3. Shared helpers to hoist: `send()` wrapper, `abortChatLoops`, `bindCreatedSession`, `boundAgentId`, `refreshAllPanels`/`scheduleBarSync`, `askConfirm`.
4. Extension hooks (`extensionForCallback/Bar/Command`) run **before** built-ins in all four dispatchers — preserve that precedence.

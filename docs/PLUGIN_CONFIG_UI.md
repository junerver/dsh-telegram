# Plugin-page configuration form — implementation notes

This plugin's user-facing settings (Bot Token / User ID / proxy / language /
auto-start / reply-bar / live-feed) are edited **directly on the DSH Plugins
page**, matching dsh-context and ds-harness-remote. Full write-up lives in the
knowledge base:
`E:\GitHub\Doc\All-In-Ai\ai编程工具\DSH\DSH 插件页配置表单实战踩坑总结.md`.

## The one rule that cost the most time

This DSH version **does not auto-render a plugin's `Config`** on the Plugins
page. Two halves are required — miss either and nothing shows:

1. **Host**: `export const Config` with **every field `.volatile()`**. The
   `dsh-settings` service only projects volatile fields into a form; a
   non-volatile schema yields no settings namespace at all.
2. **Client**: `client.js` (declared via `dsh.client` + `./client`) registers
   into slot **`plugins.bundle.config`** keyed by the **package name**
   (`@junerver/dsh-telegram`). That is the slot dsh-context uses; the form then
   renders **on the plugin detail page itself**.

## Slot choice — pick deliberately

| Slot | key | appears |
|---|---|---|
| `plugins.bundle.config` | package name | **on the bundle detail page** (what we want) |
| `plugins.row.config` | `<pkg>#<rowId>` | inside the row's sub-page (needs a click) |

`plugins.bundle.config` does **not** pass a `form` prop, so the renderer reads
the host-backed form itself: `ctx.get('configForms').get('telegram')` where
`'telegram'` is the **patch row id** (== `settings` namespace), then
`configForms.whileServed(['telegram'], register)`.

## Namespace vs package name (gotcha)

`settings.describe()` sets `ns = entry.options.id` = the patch row id
(`telegram`). dsh-context works because its package name equals its row id; ours
differ (`@junerver/dsh-telegram` vs `telegram`). So: register the slot with the
**package name**, but fetch the form with the **row id / namespace**.

## Host pitfalls

- Never call `ctx.inject([...])` directly inside `apply` — mock contexts in
  tests lack `inject` and it throws, breaking `apply`. (An earlier revision did
  this and took down `config-apply-order` + several tests.)
- Volatile config values arrive as refs (`{ get() }`) or `!!js` markers
  (`{ __jsExpr }`); `readUserSettings` unwraps them.
- Apply live via a `settings/document-updated` listener (volatile edits do not
  remount); restart the poller only when the token / `autoStart` changed.
- When self-diagnosing with `settings.describe()`, call it **after** `apply`
  returns (e.g. `setTimeout` 1.5s): inside `apply` your own fiber is not yet
  `ACTIVE` and you get a false negative.

## Verify

- `cordis_inspect_query` → `client / Slots / listSubTree {root:"plugins.bundle.config"}`
  shows our key in `occupants` ⇒ the client bundle loaded and registered.
- `host / Config / listConfigs {entry:"include:telegram"}` shows every field
  with `x-cordis.volatile: true`.
- Tests: `test/plugin-form.test.mjs`, `test/plugin-settings-namespace.test.mjs`,
  `test/client-render.test.mjs`.

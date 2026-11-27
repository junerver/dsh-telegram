/**
 * User-facing configuration for dsh-telegram, surfaced directly on the DSH
 * Plugins page (row detail) — the same mechanism dsh-context / ds-harness-remote
 * use.
 *
 * Two halves cooperate:
 *  - This module exports `Config`, a schemastery schema whose fields are all
 *    `.volatile()`. The Host `settings` service only exposes a form for a
 *    plugin entry when its Config has volatile fields (see dsh-settings
 *    `volatileForm`); the entry id (`telegram`) becomes the settings namespace.
 *  - `client.js` registers a renderer into the `plugins.row.config` slot keyed
 *    `@junerver/dsh-telegram#telegram` and draws the fields, saving through the
 *    host-backed form scope.
 *
 * Volatile means edits apply WITHOUT remounting the plugin: the value is read
 * at runtime through the volatile reference (see `readUserSettings`, which
 * unwraps `.get()`) and the plugin also reacts to `internal/update`.
 *
 * Backward compatibility: blank fields fall back to env vars /
 * `.telegram-token` / proxy file / `.pi/telegram.json`, so headless
 * deployments keep working unchanged.
 */
import z from "@deepseek-ai/schemastery";

/** Namespace the settings service keys this form on (== the patch row id). */
export const SETTINGS_NAMESPACE = "telegram";

// schemastery >=3.19 (the DSH runtime) exposes `.volatile()`; the devDependency
// typing is older, so cast. Every field MUST be volatile: the Host settings
// service projects only volatile fields into the plugin-page form.
const v = <T>(s: T): T => {
  const schema = s as unknown as { volatile?(): T; extra?(k: string, val: unknown): T };
  if (typeof schema.volatile === "function") return schema.volatile();
  if (typeof schema.extra === "function") return schema.extra("volatile", true);
  return s;
};

/**
 * Plugin-page configuration form. Field ids are stable: the settings form is
 * keyed by the entry `telegram` and these keys become the row's volatile
 * fields. `readUserSettings` reads them back (as live values) at apply time.
 */
export const Config = z.object({
  token: v(
    z
      .string()
      .role("secret")
      .description("Telegram Bot Token（@BotFather 获取）。留空则回退到环境变量 TELEGRAM_BOT_TOKEN 或 .telegram-token 文件。"),
  ),
  userId: v(
    z
      .string()
      .description("允许使用该 bot 的 Telegram 数字 User ID（@userinfobot 获取），多个用逗号分隔。留空=沿用 .pi/telegram.json 的 security.allowedChatIds。"),
  ),
  proxy: v(
    z
      .string()
      .description("访问 Telegram 的代理地址，如 http://127.0.0.1:7890。留空则用环境变量 TG_PROXY / HTTPS_PROXY 或 dsh-telegram-proxy.txt。"),
  ),
  language: v(
    z
      .union(["zh", "en"])
      .default("zh")
      .description("界面语言：zh（中文）或 en（英文）。"),
  ),
  autoStart: v(
    z
      .boolean()
      .description("挂载后是否自动开始长轮询（等价于 watch.autoStart）。不设置则沿用 profile patch / .pi/telegram.json 的值。"),
  ),
  showBar: v(
    z
      .boolean()
      .description("是否显示底部常驻按钮键盘（等价于 bar.enabled）。不设置则沿用已有配置。"),
  ),
  liveFeed: v(
    z
      .boolean()
      .description("是否实时流式显示思考过程与工具调用（等价于 outbound.liveFeed）。不设置则沿用已有配置。"),
  ),
});

export interface UserSettings {
  token?: string;
  userIds?: number[];
  proxy?: string;
  language?: "zh" | "en";
  autoStart?: boolean;
  showBar?: boolean;
  liveFeed?: boolean;
}

/**
 * Read a Config field that may be a plain value, a volatile reference (`.get()`),
 * or a JS-expression marker (`{ __jsExpr }` from a YAML `!!js` scalar).
 */
function deref(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "object") {
    const maybe = value as { get?: () => unknown; __jsExpr?: unknown };
    if (typeof maybe.get === "function") {
      try {
        return deref(maybe.get());
      } catch {
        return undefined;
      }
    }
    if (typeof maybe.__jsExpr === "string") return undefined;
  }
  return value;
}

/**
 * Project a loader-provided config into plain JSON values: recursively unwrap
 * volatile `.get()` references and drop `!!js` expression markers (which have no
 * usable value until evaluated). The result is safe to hand to the runtime
 * config normalizer, which validates `language` etc. as plain scalars — a raw
 * volatile ref object would otherwise fail `must be a string`.
 */
export function plainConfigValues(raw: unknown): unknown {
  const value = deref(raw);
  if (Array.isArray(value)) return value.map((item) => plainConfigValues(item));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const next = deref(child);
      if (next === undefined) continue; // dropped expr marker or unreadable ref
      out[key] = plainConfigValues(next);
    }
    return out;
  }
  return value;
}

/** Parse a comma/space separated id list into numbers. */function parseIds(value: string | undefined): number[] | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const ids = value
    .split(/[,，\s]+/)
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  return ids.length > 0 ? ids : undefined;
}

/**
 * Turn the saved form values (the loader entry `config`, whose volatile fields
 * carry live values) into a typed UserSettings. Missing/blank fields stay
 * undefined so callers can fall back to env / files / `.pi/telegram.json`.
 */
export function readUserSettings(raw: unknown): UserSettings {
  if (raw === null || typeof raw !== "object") return {};
  const record = raw as Record<string, unknown>;
  const out: UserSettings = {};

  const token = deref(record.token);
  if (typeof token === "string" && token.trim() !== "") out.token = token.trim();

  const userId = deref(record.userId);
  const ids = parseIds(typeof userId === "string" ? userId : undefined);
  if (ids !== undefined) out.userIds = ids;

  const proxy = deref(record.proxy);
  if (typeof proxy === "string" && proxy.trim() !== "") out.proxy = proxy.trim();

  const language = deref(record.language);
  if (language === "zh" || language === "en") out.language = language;

  const autoStart = deref(record.autoStart);
  if (typeof autoStart === "boolean") out.autoStart = autoStart;

  const showBar = deref(record.showBar);
  if (typeof showBar === "boolean") out.showBar = showBar;

  const liveFeed = deref(record.liveFeed);
  if (typeof liveFeed === "boolean") out.liveFeed = liveFeed;

  return out;
}

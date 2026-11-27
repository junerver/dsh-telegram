/**
 * User-facing configuration form for dsh-telegram, rendered by DSH's Settings
 * page from a schemastery schema. Users fill the bot token, their Telegram user
 * id, the proxy (needed where api.telegram.org is DNS-poisoned / blocked), the
 * UI language, and the reply-keyboard toggle — no hand-editing of config files.
 *
 * Resolution precedence at runtime (see resolveUserSettings): this form's saved
 * values win; anything left blank falls back to env vars / the legacy
 * `.pi/telegram.json` / `.telegram-token` files, so existing deployments keep
 * working.
 */
import z from "@deepseek-ai/schemastery";

/** Namespace the settings service keys this form on. */
export const SETTINGS_NAMESPACE = "dsh-telegram";

export const Config = z.object({
  token: z
    .string()
    .role("secret")
    .description("Telegram Bot Token（@BotFather 获取）。留空则回退到环境变量 TELEGRAM_BOT_TOKEN 或 .telegram-token 文件。"),
  userId: z
    .string()
    .description("允许使用该 bot 的 Telegram 数字 User ID（@userinfobot 获取），可逗号分隔多个。留空=不限制。"),
  proxy: z
    .string()
    .description("访问 Telegram 的代理地址，如 http://127.0.0.1:7890。留空则用环境变量 HTTPS_PROXY 或 dsh-telegram-proxy.txt。"),
  language: z
    .union(["zh", "en"])
    .default("zh")
    .description("界面语言：zh（中文）或 en（英文）。"),
  showBar: z
    .boolean()
    .default(false)
    .description("是否显示底部常驻按钮键盘。关闭（默认）可让聊天界面更干净，功能仍可通过 /menu 访问。"),
  liveFeed: z
    .boolean()
    .default(false)
    .description("是否实时流式显示思考过程与工具调用。关闭（默认）只显示最终回复，界面更简洁（类似 Hermes）。"),
});

export interface UserSettings {
  token?: string;
  userIds?: number[];
  proxy?: string;
  language?: "zh" | "en";
  showBar?: boolean;
  liveFeed?: boolean;
}

/** Parse a comma/space separated id list into numbers. */
function parseIds(value: string | undefined): number[] | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const ids = value
    .split(/[,，\s]+/)
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  return ids.length > 0 ? ids : undefined;
}

/**
 * Turn the saved form values (the settings namespace `value`) into a typed
 * UserSettings. Missing/blank fields stay undefined so callers can fall back.
 */
export function readUserSettings(raw: unknown): UserSettings {
  if (raw === null || typeof raw !== "object") return {};
  const record = raw as Record<string, unknown>;
  const out: UserSettings = {};
  if (typeof record.token === "string" && record.token.trim() !== "") out.token = record.token.trim();
  const ids = parseIds(typeof record.userId === "string" ? record.userId : undefined);
  if (ids !== undefined) out.userIds = ids;
  if (typeof record.proxy === "string" && record.proxy.trim() !== "") out.proxy = record.proxy.trim();
  if (record.language === "zh" || record.language === "en") out.language = record.language;
  if (typeof record.showBar === "boolean") out.showBar = record.showBar;
  if (typeof record.liveFeed === "boolean") out.liveFeed = record.liveFeed;
  return out;
}

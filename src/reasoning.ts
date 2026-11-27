/**
 * Reasoning effort — a per-chat preference that steers how much deliberation
 * the agent applies. Mirrors codex-telegram-bot: implemented as a concise
 * directive prepended to inbound messages so it works regardless of
 * backend-specific knobs (dsh providers without reasoning metadata reject
 * the official reasoningEffort route with UNSUPPORTED_REASONING_EFFORT).
 */
import { type Language, translate } from "./i18n.js";

export const REASONING_EFFORTS = ["minimal", "low", "medium", "high", "max"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export const REASONING_DEFAULT: ReasoningEffort = "medium";

const DIRECTIVE: Record<ReasoningEffort, string> = {
  minimal: "Answer directly and briefly with minimal deliberation.",
  low: "Keep reasoning light; prefer a quick, concise solution.",
  medium: "", // default behaviour — no directive
  high: "Think carefully and thoroughly before answering; verify your work.",
  max: "Use maximum rigor: explore edge cases, double-check assumptions, and verify the result before finishing.",
};

/** i18n key per effort level (label shown to the user). */
const LABEL_KEY: Record<ReasoningEffort, string> = {
  minimal: "reasoning.label.minimal",
  low: "reasoning.label.low",
  medium: "reasoning.label.medium",
  high: "reasoning.label.high",
  max: "reasoning.label.max",
};

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === "string" && (REASONING_EFFORTS as readonly string[]).includes(value);
}

export function reasoningDirective(effort: ReasoningEffort): string {
  return DIRECTIVE[effort];
}

/** Localized effort label. `lang` defaults to the fork default (zh); callers
 * that know the chat language may pass it. */
export function reasoningLabel(effort: ReasoningEffort, lang: Language = "zh"): string {
  return translate(lang)(LABEL_KEY[effort]);
}

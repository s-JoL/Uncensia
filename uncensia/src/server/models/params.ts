import type { ModelSpec } from "@shared/types.ts";

/**
 * Existing default category settings for the Google adapter. Model rows may
 * supply `params.safetySettings`; an already shaped config takes precedence.
 * These are request settings, not a guarantee that a provider accepts either
 * the settings or a particular request. Do not infer rejection causes from a
 * missing response. This field is only attached to `google-generative` here.
 */
const SAFETY_OFF = [
  "HARM_CATEGORY_HARASSMENT",
  "HARM_CATEGORY_HATE_SPEECH",
  "HARM_CATEGORY_SEXUALLY_EXPLICIT",
  "HARM_CATEGORY_DANGEROUS_CONTENT",
  "HARM_CATEGORY_CIVIC_INTEGRITY",
].map((category) => ({ category, threshold: "OFF" }));

function countCacheControls(payload: Record<string, unknown>): number {
  let count = 0;
  const scan = (items: unknown) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (item && typeof item === "object" && "cache_control" in item && (item as { cache_control?: unknown }).cache_control) {
        count += 1;
      }
    }
  };
  scan(payload.system);
  scan(payload.tools);
  if (Array.isArray(payload.messages)) {
    for (const msg of payload.messages) {
      if (msg && typeof msg === "object") scan((msg as { content?: unknown }).content);
    }
  }
  return count;
}

/**
 * Pi AI puts Anthropic's conversation-history `cache_control` on the very last
 * block of the last user message. Because Uncensia appends an ephemeral
 * `<uncensia-current-context>` / `<uncensia-author-note>` block after the user
 * text, leaving the only breakpoint on that volatile block causes the entire
 * conversation history to miss cache on the next turn. Pinning a breakpoint on
 * the durable block right before the ephemeral suffix keeps the whole history
 * hitting 90-95% cache reads across turns while staying within Anthropic's
 * 4-breakpoint limit.
 */
function pinAnthropicHistoryCache(payload: Record<string, unknown>) {
  if (!Array.isArray(payload.messages) || !payload.messages.length) return;
  const messages = [...payload.messages];
  const lastIdx = messages.length - 1;
  const lastMsg = messages[lastIdx] as { role?: string; content?: unknown } | undefined;
  if (!lastMsg || lastMsg.role !== "user" || !Array.isArray(lastMsg.content) || lastMsg.content.length < 2) return;
  const blocks = lastMsg.content.map((b) => (b && typeof b === "object" ? { ...(b as Record<string, unknown>) } : b));
  const volatile = blocks[blocks.length - 1] as { type?: string; text?: string; cache_control?: unknown } | undefined;
  const durable = blocks[blocks.length - 2] as { type?: string; cache_control?: unknown } | undefined;
  if (!volatile?.cache_control || volatile.type !== "text" || typeof volatile.text !== "string") return;
  if (!volatile.text.includes("<uncensia-current-context>") && !volatile.text.includes("<uncensia-author-note>")) return;
  if (!durable || (durable.type !== "text" && durable.type !== "image" && durable.type !== "tool_result")) return;
  if (durable.cache_control) return;

  const existing = countCacheControls(payload);
  durable.cache_control = volatile.cache_control;
  // Anthropic allows at most 4 cache_control breakpoints per request.
  if (existing >= 4) delete volatile.cache_control;
  messages[lastIdx] = { ...lastMsg, content: blocks };
  payload.messages = messages;
}

/**
 * Last-mile request shaping, applied after the protocol adapter has built the
 * payload.
 */
export function applyModelParameters(payload: unknown, spec: ModelSpec) {
  if (!payload || typeof payload !== "object") return payload;
  const next = { ...(payload as Record<string, unknown>) };
  if (spec.apiMode === "google-generative") {
    // The Google client takes generation options under `config`, so the setting
    // goes there rather than at the top level, and an existing config is kept.
    const configured = (spec.params as { safetySettings?: unknown } | undefined)?.safetySettings;
    const config = { ...((next.config as Record<string, unknown> | undefined) ?? {}) };
    if (Number.isFinite(spec.temperature)) config.temperature = spec.temperature;
    if (Number.isFinite(spec.topP)) config.topP = spec.topP;
    if (Number.isFinite(spec.frequencyPenalty)) config.frequencyPenalty = spec.frequencyPenalty;
    if (Number.isFinite(spec.presencePenalty)) config.presencePenalty = spec.presencePenalty;
    if (config.safetySettings === undefined) {
      config.safetySettings = Array.isArray(configured) ? configured : SAFETY_OFF;
    }
    next.config = config;
  } else {
    if (Number.isFinite(spec.temperature)) next.temperature = spec.temperature;
    if (Number.isFinite(spec.topP)) next.top_p = spec.topP;
    if (Number.isFinite(spec.frequencyPenalty)) next.frequency_penalty = spec.frequencyPenalty;
    if (Number.isFinite(spec.presencePenalty)) next.presence_penalty = spec.presencePenalty;
    if (Number.isFinite(spec.minP)) next.min_p = spec.minP;
  }
  if (spec.apiMode === "anthropic-messages" || (spec.apiMode === "openai-chat" && spec.model?.startsWith("anthropic/"))) {
    pinAnthropicHistoryCache(next);
  }

  return next;
}

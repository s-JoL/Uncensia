/**
 * Bounded single-shot sub-agent tool (`delegate_subtask`).
 *
 * Keeps long-running creative writing or RP transcripts clean by running
 * auxiliary tasks — library synthesis, timeline/continuity auditing, or
 * translating a Chinese story scene into an exact Lustify / Seedream 5.5
 * prompt — in an isolated side context without polluting main conversation
 * history.
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { isChatKind } from "@shared/types.ts";
import { sideRequestOptions, type ModelRegistry } from "../models/registry.ts";
import type { Store } from "../store/store.ts";

const ROLES: Record<string, string> = {
  research: "You are a concise research and continuity analyst. Synthesize the provided material accurately without fabricating facts. Return structured, compact findings.",
  prompt_craft: "You are a visual prompt director for Lustify V10 (Krea 2 + Qwen3-VL photographic checkpoint) and ByteDance Seedream 5.5 Spicy (T2I/I2I). For Lustify/Krea 2, write ONE 120-250 word natural-language English paragraph of full sentences: subject appearance & wardrobe/undress state -> exact pose & per-limb contact geometry -> setting & textures -> camera/lens/framing -> lighting direction -> palette/film grain (no SD1.5 tag soup, no weighting syntax, no euphemisms). For Seedream 5.5, write concise full sentences with subject/action first, explicit Image 1/Image 2 roles for edits/compositing, explicit preservation anchors, and end with 'Set a transparent background.' if transparency is requested. Output only the ready-to-use prompt.",
  outline: "You are a fiction story editor. Organize plot beats, character continuity, unresolved threads, and pacing concisely.",
  general: "You are a focused helper executing one isolated sub-task. Return a concise, direct result with no preamble.",
};

export function subagentTool(
  registry: ModelRegistry,
  store: Store,
  fallbackModelId: string,
): AgentTool {
  return {
    name: "delegate_subtask",
    label: "delegate_subtask",
    description: "Run an isolated single-shot sub-task on a chat model without bloating the main conversation context. Useful for summarizing long excerpts, checking story continuity, or drafting a direct image prompt (role='prompt_craft') on a specialized model such as Grok or a fast Flash model.",
    parameters: Type.Object({
      intent: Type.String({ description: "Short progress label shown to the user." }),
      role: Type.Optional(Type.Union([
        Type.Literal("research"),
        Type.Literal("prompt_craft"),
        Type.Literal("outline"),
        Type.Literal("general"),
      ], { description: "Sub-task specialist role." })),
      task: Type.String({ minLength: 1, maxLength: 16_000, description: "Self-contained instructions and input data for the sub-task." }),
      model_id: Type.Optional(Type.String({ description: "Optional enabled chat model ID (e.g. a faster or specialized model). Defaults to the current conversation model." })),
    }),
    execute: async (_callId, rawArgs, signal) => {
      const args = (rawArgs ?? {}) as { role?: string; task?: string; model_id?: string };
      const task = typeof args.task === "string" ? args.task.trim() : "";
      if (!task) throw new Error("task is required");
      let chosenId = fallbackModelId;
      if (typeof args.model_id === "string" && args.model_id.trim()) {
        const candidate = store.getModel(args.model_id.trim());
        if (!candidate || !candidate.enabled || !isChatKind(candidate.kind)) {
          throw new Error(`Requested sub-task model is unavailable: ${args.model_id}`);
        }
        chosenId = candidate.id;
      }
      const { model, spec } = registry.resolve(chosenId);
      const systemPrompt = ROLES[args.role ?? "general"] ?? ROLES.general!;
      const reply = await registry.runtime.completeSimple(
        model,
        {
          systemPrompt,
          messages: [{ role: "user", content: [{ type: "text", text: task }], timestamp: Date.now() }],
        } as never,
        { signal, ...sideRequestOptions(spec) } as never,
      );
      const text = (reply.content ?? [])
        .filter((part) => (part as { type?: string }).type === "text")
        .map((part) => (part as { text?: string }).text ?? "")
        .join("")
        .trim();
      if (!text) throw new Error("Sub-task returned no text");
      return {
        content: [{ type: "text", text }],
        details: { structuredContent: { modelId: spec.id, model: spec.name, role: args.role ?? "general" } },
      };
    },
  };
}

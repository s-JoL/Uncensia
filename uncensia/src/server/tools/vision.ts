import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { encodeForModel, locateImage } from "../images.ts";
import type { Store } from "../store/store.ts";
import { IMAGE_DISPLAY_DESCRIPTION, INTENT_DESCRIPTION } from "./descriptions.ts";

/**
 * Loads one picture into the conversation.
 *
 * History carries images as `[image image_id=…]` lines rather than pixels, so
 * looking is something the model does when it decides the answer depends on
 * what is in the frame. That is the whole point: Uncensia has no way to know from
 * the wording of a turn which picture matters, and the model does.
 *
 * The result is not persisted as an image, so a second turn that needs the same
 * picture asks again. Paying per look is what keeps a hundred-turn conversation
 * from carrying a hundred images it stopped caring about.
 */
export function viewImageTool(store: Store): AgentTool {
  return {
    name: "view_image",
    label: "view_image",
    description:
      "Look at one or more images (up to 4 at once for side-by-side face/outfit/series consistency comparison) that already exist — uploaded, generated, or named by [image image_id=…] earlier in the conversation. Copy each image_id exactly. Call this whenever your answer depends on what the picture actually shows; editing an image does not require it, because edit_image reads the pixels itself. " + IMAGE_DISPLAY_DESCRIPTION,
    parameters: Type.Unsafe({
      type: "object",
      properties: {
        intent: { type: "string", description: INTENT_DESCRIPTION },
        image_id: { type: "string", description: "One exact image_id to look at." },
        image_ids: {
          type: "array",
          items: { type: "string" },
          maxItems: 4,
          description: "Optional list of up to 4 exact image_ids to inspect together side-by-side (e.g. comparing a reference portrait against newly generated frames).",
        },
      },
      required: ["intent"],
    }),
    execute: async (_callId, params) => {
      const args = (params ?? {}) as { image_id?: unknown; image_ids?: unknown };
      const requested = [
        ...(typeof args.image_id === "string" && args.image_id.trim() ? [args.image_id.trim()] : []),
        ...(Array.isArray(args.image_ids) ? args.image_ids.filter((v): v is string => typeof v === "string" && Boolean(v.trim())).map((v) => v.trim()) : []),
      ];
      const uniqueIds = [...new Set(requested)].slice(0, 4);
      if (!uniqueIds.length) {
        throw new Error("Provide image_id or image_ids with at least one exact image ID.");
      }
      const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [];
      const imageRefs: Array<{ image_id: string; mime_type: string }> = [];
      for (const id of uniqueIds) {
        const located = locateImage(store, id);
        const encoded = located && (await encodeForModel(id, located.diskPath, located.mime));
        if (!encoded) {
          throw new Error(`There is no readable image ${id}. Copy an image_id exactly as it appears in the conversation.`);
        }
        content.push({ type: "text", text: `Image ${id}.` }, { type: "image", ...encoded });
        imageRefs.push({ image_id: id, mime_type: located!.mime });
      }
      return {
        content,
        details: {
          structuredContent: {
            image_id: imageRefs[0]!.image_id,
            mime_type: imageRefs[0]!.mime_type,
            image_refs: imageRefs,
          },
        },
      };
    },
  };
}

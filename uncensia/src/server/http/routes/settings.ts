import { Hono, type Context } from "hono";
import type {
  ApiMode,
  Capabilities,
  McpServer,
  ModelInput,
  ModelKind,
  PromptSettings,
  ProviderInput,
} from "@shared/types.ts";
import { API_MODES, isChatKind } from "@shared/types.ts";
import { SECRET, type Config } from "../../config.ts";
import { adapterOps, GenerationError } from "../../generation/index.ts";
import { slug } from "../../ids.ts";
import { discoverModels } from "../../models/catalogue.ts";
import { sideRequestOptions } from "../../models/registry.ts";
import { modelReference } from "../../models/reference.ts";
import { managedSkills, createSkill, updateSkill } from "../../tools/skill-management.ts";
import {
  agentResources,
  createExtension,
  deleteExtension,
  installPackage,
  removePackage,
  setPackageEnabled,
  updateExtension,
  updatePackage,
} from "../../tools/extension-management.ts";
import { learningHistory } from "../../tools/learning.ts";
import { deleteMod, listMods, readMod, saveMod, setModEnabled } from "../../mods.ts";
import { providerAuth } from "../../models/auth.ts";
import { DEFAULT_GLOBAL_PROMPT, DEFAULT_TOOL_PROMPT } from "../../prompts/defaults.ts";
import { listPresets, saveCustomPresets } from "../../prompts/presets.ts";
import type { Services } from "../../services.ts";
import type { Store } from "../../store/store.ts";
import { readJson } from "../body.ts";
import { fail, failFromError } from "../errors.ts";

const API_MODE_IDS = new Set(API_MODES.map((mode) => mode.id));

function apiMode(input: unknown): ApiMode | undefined {
  return typeof input === "string" && API_MODE_IDS.has(input as ApiMode) ? (input as ApiMode) : undefined;
}

const proposalFailure = (context: Context, error: unknown) => {
  const status = (error as { status?: number }).status;
  return fail(context, status === 404 || status === 409 ? status : 400, status === 404 ? "not_found" : "invalid", error instanceof Error ? error.message : String(error));
};

export function settingsRoutes(services: Services) {
  const app = new Hono();
  const { store, config, vault, registry, mcp } = services;
  app.get("/learning/history", context => context.json({ items: learningHistory() }));

  app.get("/usage", (context) => {
    const days = Number(context.req.query("days") ?? 30);
    return context.json(store.usageSummary(Number.isFinite(days) ? days : 30));
  });

  app.get("/presets", (context) => context.json({ items: listPresets(store) }));

  app.put("/presets", async (context) => {
    const body = await readJson<{ items?: unknown }>(context);
    try {
      return context.json({ items: saveCustomPresets(store, body.items ?? []) });
    } catch (error) {
      return fail(context, 400, "invalid", error instanceof Error ? error.message : String(error));
    }
  });
  app.get("/usage", context => {
    const days = Number(context.req.query("days") ?? 30);
    return context.json(store.usageSummary(Number.isFinite(days) ? days : 30));
  });
  app.get("/presets", context => context.json({ items: listPresets(store) }));
  app.put("/presets", async context => {
    const body = await readJson<{ items?: unknown }>(context);
    try { return context.json({ items: saveCustomPresets(store, body.items) }); }
    catch (error) { return fail(context, 400, "invalid", error instanceof Error ? error.message : String(error)); }
  });

  // ------------------------------------------------------------------- mods
  // The owner edits mods here; the assistant through manage_mod. Both validate
  // the same schema, and nothing in a mod runs.
  app.get("/mods", context => context.json(listMods()));
  app.get("/mods/:name", context => {
    try { return context.json(readMod(context.req.param("name"))); }
    catch (error) { return proposalFailure(context, error); }
  });
  app.put("/mods/:name", async context => {
    const body = await readJson<{ manifest: unknown; revision?: string }>(context);
    const manifest = body.manifest && typeof body.manifest === "object" ? { ...(body.manifest as object), name: context.req.param("name") } : body.manifest;
    try { const saved = saveMod(manifest, body.revision); return context.json({ name: saved.name }); }
    catch (error) { return proposalFailure(context, error); }
  });
  app.patch("/mods/:name", async context => {
    const body = await readJson<{ enabled: boolean }>(context);
    if (typeof body.enabled !== "boolean") return fail(context, 400, "invalid", "enabled must be true or false");
    try { setModEnabled(context.req.param("name"), body.enabled); return context.json({ enabled: body.enabled }); }
    catch (error) { return proposalFailure(context, error); }
  });
  app.delete("/mods/:name", context => {
    try { deleteMod(context.req.param("name")); return context.body(null, 204); }
    catch (error) { return proposalFailure(context, error); }
  });

  // Proposals wait for the person; accepting writes through the same skill and
  // memory paths as everything else, so history and next-run discovery apply.
  app.get("/conversations/:id/learning-proposals", context => context.json({ items: services.runtime.reflection.list(context.req.param("id")) }));
  app.post("/learning-proposals/:id/accept", async context => {
    const body = await readJson<{ as?: "memory" }>(context);
    try { return context.json(services.runtime.reflection.accept(context.req.param("id"), body.as === "memory" ? "memory" : undefined)); }
    catch (error) { return proposalFailure(context, error); }
  });
  app.post("/learning-proposals/:id/dismiss", context => {
    try { return context.json(services.runtime.reflection.dismiss(context.req.param("id"))); }
    catch (error) { return proposalFailure(context, error); }
  });

  const workspace = () => config.capabilities().coding.workspace;
  const statusOf = (error: unknown) => ((error as { status?: number }).status === 404 ? 404 : (error as { status?: number }).status === 409 ? 409 : 400);
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

  app.get("/extensions", async context => context.json(await agentResources(workspace())));

  app.post("/extensions", async context => {
    const body = await readJson<{ name?: string; content?: string }>(context);
    if (typeof body.name !== "string" || typeof body.content !== "string") return fail(context, 400, "invalid", "name and content are required");
    try {
      createExtension(body.name, body.content);
      return context.json({ ok: true }, 201);
    } catch (error) {
      return fail(context, 400, "invalid", message(error));
    }
  });

  // Package routes are registered before `/extensions/:id` so "packages" is
  // never read as an extension id. Installing runs npm or git and then, on
  // the next run, the package's code. The client shows that warning; the
  // server only checks the request shape.
  app.post("/extensions/packages", async context => {
    const body = await readJson<{ source?: string }>(context);
    if (typeof body.source !== "string") return fail(context, 400, "invalid", "source is required");
    try {
      const log = await installPackage(workspace(), body.source);
      return context.json({ ok: true, log }, 201);
    } catch (error) {
      return fail(context, 400, "install_failed", message(error));
    }
  });

  app.post("/extensions/packages/update", async context => {
    const body = await readJson<{ source?: string }>(context);
    if (typeof body.source !== "string") return fail(context, 400, "invalid", "source is required");
    try {
      return context.json({ ok: true, log: await updatePackage(workspace(), body.source) });
    } catch (error) {
      return fail(context, statusOf(error), "update_failed", message(error));
    }
  });

  app.patch("/extensions/packages", async context => {
    const body = await readJson<{ source?: string; enabled?: boolean }>(context);
    if (typeof body.source !== "string" || typeof body.enabled !== "boolean") return fail(context, 400, "invalid", "source and enabled are required");
    try {
      setPackageEnabled(body.source, body.enabled);
      return context.json({ ok: true });
    } catch (error) {
      return fail(context, statusOf(error), "invalid", message(error));
    }
  });

  app.delete("/extensions/packages", async context => {
    const body = await readJson<{ source?: string }>(context);
    if (typeof body.source !== "string") return fail(context, 400, "invalid", "source is required");
    try {
      await removePackage(workspace(), body.source);
      return context.json({ ok: true });
    } catch (error) {
      return fail(context, statusOf(error), "invalid", message(error));
    }
  });

  app.patch("/extensions/:id", async context => {
    const extension = (await agentResources(workspace())).extensions.find(item => item.id === context.req.param("id"));
    if (!extension) return fail(context, 404, "not_found", "Extension not found");
    const body = await readJson<{ content?: string; revision?: string; enabled?: boolean }>(context);
    if ((body.content !== undefined && typeof body.content !== "string") || (body.enabled !== undefined && typeof body.enabled !== "boolean")) {
      return fail(context, 400, "invalid", "Invalid extension settings");
    }
    try {
      updateExtension(extension, body);
      return context.json({ ok: true });
    } catch (error) {
      return fail(context, statusOf(error), "invalid", message(error));
    }
  });

  app.delete("/extensions/:id", async context => {
    const extension = (await agentResources(workspace())).extensions.find(item => item.id === context.req.param("id"));
    if (!extension) return fail(context, 404, "not_found", "Extension not found");
    try {
      deleteExtension(extension);
      return context.json({ ok: true });
    } catch (error) {
      return fail(context, 400, "invalid", message(error));
    }
  });

  app.get("/skills", context => context.json(managedSkills(config.capabilities().coding.workspace)));
  app.post("/skills", async context => {
    const body = await readJson<{ content?: string }>(context);
    if (typeof body.content !== "string") return fail(context, 400, "invalid", "content is required");
    try { createSkill(body.content); return context.json({ ok: true }, 201); }
    catch (error) { return fail(context, 400, "invalid", String(error)); }
  });
  app.patch("/skills/:id", async context => {
    const skill = managedSkills(config.capabilities().coding.workspace).items.find(item => item.id === context.req.param("id"));
    if (!skill) return fail(context, 404, "not_found", "Skill not found");
    const body = await readJson<{ content?: string; revision?: string; enabled?: boolean }>(context);
    if ((body.content !== undefined && typeof body.content !== "string") || (body.enabled !== undefined && typeof body.enabled !== "boolean")) return fail(context, 400, "invalid", "Invalid skill settings");
    try { updateSkill(skill, body); return context.json({ ok: true }); }
    catch (error) { return fail(context, (error as { status?: number }).status === 409 ? 409 : 400, "invalid", String(error)); }
  });

  app.get("/background-tasks", context => context.json({ items: store.listBackgroundTasks() }));

  // --------------------------------------------------------------- providers

  app.get("/providers", (context) => context.json(store.listProviders()));

  app.post("/providers", async (context) => {
    const body = await readJson<ProviderInput>(context);
    if (!body.name || !body.baseUrl) return fail(context, 400, "invalid", "name and baseUrl are required");
    const id = slug(body.id || body.name, "provider");
    if (store.getProvider(id)) return fail(context, 409, "conflict", `Provider ${id} already exists`);
    const provider = store.upsertProvider({ ...body, id, name: body.name, baseUrl: body.baseUrl });
    if (body.apiKey) vault.set(SECRET.provider(id), body.apiKey);
    services.reload();
    return context.json(store.getProvider(provider.id), 201);
  });

  app.patch("/providers/:id", async (context) => {
    const id = context.req.param("id");
    const existing = store.getProvider(id);
    if (!existing) return fail(context, 404, "not_found", "Provider not found");
    const body = await readJson<ProviderInput>(context);
    store.upsertProvider({
      id,
      name: body.name ?? existing.name,
      baseUrl: body.baseUrl ?? existing.baseUrl,
      enabled: body.enabled ?? existing.enabled,
      // Carried as sent rather than defaulted to the stored value: the store
      // keeps the old style on `undefined` and clears it on an explicit null,
      // which is how a provider goes back to bearer.
      auth: body.auth,
    });
    if (typeof body.apiKey === "string") vault.set(SECRET.provider(id), body.apiKey);
    services.reload();
    return context.json(store.getProvider(id));
  });

  app.delete("/providers/:id", (context) => {
    store.deleteProvider(context.req.param("id"));
    services.reload();
    return context.body(null, 204);
  });

  app.put("/providers/:id/key", async (context) => {
    const id = context.req.param("id");
    if (!store.getProvider(id)) return fail(context, 404, "not_found", "Provider not found");
    const body = await readJson<{ value: string }>(context);
    vault.set(SECRET.provider(id), body.value ?? "");
    services.reload();
    return context.body(null, 204);
  });

  app.delete("/providers/:id/key", (context) => {
    vault.delete(SECRET.provider(context.req.param("id")));
    services.reload();
    return context.body(null, 204);
  });

  /**
   * Sends one tiny real request through a chat model of this provider. A model
   * list that loads proves the address, not the key: OpenRouter lists models to
   * anyone. Only a completion shows the key, the model and the route all work.
   */
  app.post("/providers/:id/test", async (context) => {
    const provider = store.getProvider(context.req.param("id"));
    if (!provider) return fail(context, 404, "not_found", "Provider not found");
    const body = await readJson<{ modelId?: string }>(context);
    const candidates = store.listModels().filter(spec => spec.providerId === provider.id && spec.enabled && isChatKind(spec.kind));
    const spec = candidates.find(item => item.id === body.modelId) ?? candidates.find(item => item.id === config.defaultModelId()) ?? candidates[0];
    if (!spec) return context.json({ ok: false, reason: "no_chat_model", message: `${provider.name} has no enabled chat model to test` });
    const started = Date.now();
    const signal = AbortSignal.any([context.req.raw.signal, AbortSignal.timeout(30_000)]);
    try {
      const { model } = registry.resolve(spec.id);
      const reply = await registry.runtime.completeSimple(model, {
        systemPrompt: "Reply with the single word OK.",
        messages: [{ role: "user", content: [{ type: "text", text: "OK?" }], timestamp: Date.now() }],
      } as never, { signal, ...sideRequestOptions(spec), maxTokens: spec.reasoning ? 512 : 16 } as never);
      const failed = (reply as { stopReason?: string; errorMessage?: string }).stopReason === "error";
      if (failed) return context.json({ ok: false, modelId: spec.id, model: spec.name, latencyMs: Date.now() - started, message: (reply as { errorMessage?: string }).errorMessage ?? "" });
      return context.json({ ok: true, modelId: spec.id, model: spec.name, latencyMs: Date.now() - started });
    } catch (error) {
      return context.json({ ok: false, modelId: spec.id, model: spec.name, latencyMs: Date.now() - started, message: error instanceof Error ? error.message : String(error) });
    }
  });

  /** Live catalogue from the provider, so models can be added without typing ids. */
  app.get("/providers/:id/models", async (context) => {
    const provider = store.getProvider(context.req.param("id"));
    if (!provider) return fail(context, 404, "not_found", "Provider not found");
    const key = vault.get(SECRET.provider(provider.id));
    if (!key && providerAuth(provider).style !== "none") {
      return fail(context, 422, "not_configured", `${provider.name} has no API key`);
    }
    const configured = new Set(
      store.listModels().filter((spec) => spec.providerId === provider.id).map((spec) => spec.model),
    );
    try {
      const items = await discoverModels(provider, key ?? "", configured, context.req.raw.signal);
      return context.json({ items });
    } catch (error) {
      return failFromError(context, error, "upstream_error");
    }
  });

  // ------------------------------------------------------------------ models

  app.get("/model-reference", context => context.json({ reference: modelReference(context.req.query("model") ?? "") ?? null }));

  app.get("/models", (context) => {
    const generation = config.generationDefaults();
    return context.json({
      items: store.listModels(),
      defaultModelId: config.defaultModelId(),
      defaultImageModelId: generation.imageModelId,
      defaultEditModelId: generation.editModelId,
      defaultVideoModelId: generation.videoModelId,
    });
  });

  app.post("/models", async (context) => {
    const body = await readJson<ModelInput>(context);
    if (!body.providerId || !body.model) return fail(context, 400, "invalid", "providerId and model are required");
    if (!store.getProvider(body.providerId)) return fail(context, 400, "invalid", "Unknown provider");
    if (!apiMode(body.apiMode)) return fail(context, 400, "invalid", "Unknown apiMode");
    const id = slug(body.id || `${body.providerId}-${body.model}`, "model");
    if (store.getModel(id)) return fail(context, 409, "conflict", `Model ${id} already exists`);
    const model = store.upsertModel(normalizeModel({ ...body, id } as ModelInput));
    services.reload();
    return context.json(model, 201);
  });

  /**
   * Adds several models from the provider's catalogue in one write. Picking a
   * dozen models one dialog at a time is the tedious part of setting this up,
   * and a single reload beats a dozen.
   */
  app.post("/models/bulk", async (context) => {
    const body = await readJson<{ providerId: string; models: ModelInput[] }>(context);
    const provider = store.getProvider(body.providerId ?? "");
    if (!provider) return fail(context, 400, "invalid", "Unknown provider");
    const invalid = (body.models ?? []).find((entry) => entry.model && !apiMode(entry.apiMode));
    if (invalid) return fail(context, 400, "invalid", `Unknown apiMode for ${invalid.model}`);
    const added: string[] = [];
    const skipped: string[] = [];
    const pending: ReturnType<typeof normalizeModel>[] = [];
    let order = store.listModels().length;
    for (const entry of body.models ?? []) {
      if (!entry.model) continue;
      const id = slug(entry.id || `${provider.id}-${entry.model}`, "model");
      if (store.getModel(id) || added.includes(id)) {
        skipped.push(id);
        continue;
      }
      pending.push(
        normalizeModel({ ...entry, id, providerId: provider.id, sortOrder: order++ } as ModelInput),
      );
      added.push(id);
    }
    // Validate the whole selection before writing any model.
    for (const model of pending) store.upsertModel(model);
    const filled = fillEmptyDefaults(store, config, added);
    services.reload();
    const generation = config.generationDefaults();
    return context.json(
      {
        added,
        skipped,
        filled,
        defaults: {
          defaultModelId: config.defaultModelId(),
          defaultImageModelId: generation.imageModelId,
          defaultEditModelId: generation.editModelId,
          defaultVideoModelId: generation.videoModelId,
        },
      },
      201,
    );
  });

  app.patch("/models/:id", async (context) => {
    const id = context.req.param("id");
    const existing = store.getModel(id);
    if (!existing) return fail(context, 404, "not_found", "Model not found");
    const body = await readJson<ModelInput>(context);
    if (body.apiMode !== undefined && !apiMode(body.apiMode)) {
      return fail(context, 400, "invalid", "Unknown apiMode");
    }
    const merged = { ...existing, ...body, id };
    store.upsertModel(normalizeModel(merged));
    services.reload();
    return context.json(store.getModel(id));
  });

  app.delete("/models/:id", (context) => {
    store.deleteModel(context.req.param("id"));
    services.reload();
    return context.body(null, 204);
  });

  app.put("/models/default", async (context) => {
    const body = await readJson<{ modelId: string }>(context);
    if (!body.modelId || !store.getModel(body.modelId)) return fail(context, 400, "invalid", "Unknown model");
    return context.json({ defaultModelId: config.setDefaultModelId(body.modelId) });
  });

  app.put("/models/generation-defaults", async (context) => {
    const body = await readJson<{ imageModelId?: string; editModelId?: string; videoModelId?: string }>(context);
    const check = (id: string | undefined, kind: "image" | "video") => {
      if (!id) return true;
      const spec = store.getModel(id);
      return Boolean(spec && spec.kind === kind);
    };
    if (body.imageModelId && !check(body.imageModelId, "image")) {
      return fail(context, 400, "invalid", "imageModelId must be an image model");
    }
    if (body.editModelId && !check(body.editModelId, "image")) {
      return fail(context, 400, "invalid", "editModelId must be an image model");
    }
    if (body.videoModelId && !check(body.videoModelId, "video")) {
      return fail(context, 400, "invalid", "videoModelId must be a video model");
    }
    const next = config.setGenerationDefaults(body);
    return context.json({
      defaultImageModelId: next.imageModelId,
      defaultEditModelId: next.editModelId,
      defaultVideoModelId: next.videoModelId,
    });
  });

  // ------------------------------------------------------------ capabilities

  app.get("/capabilities", (context) => context.json(config.capabilities()));

  app.patch("/capabilities", async (context) => {
    const body = await readJson<Capabilities>(context);
    return context.json(config.saveCapabilities(body));
  });

  app.put("/capabilities/secrets/:name", async (context) => {
    const name = context.req.param("name");
    if (name !== SECRET.tavily && name !== SECRET.embedding) {
      return fail(context, 400, "invalid", "Unknown secret");
    }
    const body = await readJson<{ value: string }>(context);
    vault.set(name, body.value ?? "");
    return context.json(config.capabilities());
  });

  app.delete("/capabilities/secrets/:name", (context) => {
    vault.delete(context.req.param("name"));
    return context.json(config.capabilities());
  });

  // ----------------------------------------------------------------- prompts

  app.get("/prompts", (context) => context.json(config.prompts()));

  // The shipped pair, so an edited prompt is not a one-way door: an install that
  // predates a change to the recommended prompt has no other way to reach it.
  app.get("/prompts/defaults", (context) =>
    context.json({ globalPrompt: DEFAULT_GLOBAL_PROMPT, toolPrompt: DEFAULT_TOOL_PROMPT }),
  );

  app.put("/prompts", async (context) => {
    const body = await readJson<PromptSettings>(context);
    return context.json(config.savePrompts(body));
  });

  // --------------------------------------------------------------------- mcp

  app.get("/mcp/servers", (context) =>
    context.json({ items: store.listMcpServers(), status: mcp.status() }),
  );

  app.post("/mcp/servers", async (context) => {
    const body = await readJson<McpServer>(context);
    // A record is stdio or remote depending on which of the two it carries, so
    // demanding a command would make a remote server unrepresentable.
    if (!body.title || (!body.command && !body.url)) {
      return fail(context, 400, "invalid", "title and one of command or url are required");
    }
    const id = slug(body.id || body.title, "mcp");
    if (store.listMcpServers().some((server) => server.id === id)) {
      return fail(context, 409, "conflict", `MCP server ${id} already exists`);
    }
    const server = store.upsertMcpServer({
      id,
      title: body.title,
      enabled: body.enabled !== false,
      command: body.command ?? "",
      url: body.url,
      args: Array.isArray(body.args) ? body.args.map(String) : [],
      env: body.env && typeof body.env === "object" ? body.env : {},
      headers: body.headers && typeof body.headers === "object" ? body.headers : undefined,
    });
    await mcp.connect();
    return context.json(server, 201);
  });

  app.patch("/mcp/servers/:id", async (context) => {
    const id = context.req.param("id");
    const existing = store.listMcpServers().find((server) => server.id === id);
    if (!existing) return fail(context, 404, "not_found", "MCP server not found");
    const body = await readJson<McpServer>(context);
    store.upsertMcpServer({
      id,
      title: body.title ?? existing.title,
      enabled: body.enabled ?? existing.enabled,
      // An empty string is how the client switches sides — it clears the half
      // that no longer applies — so only an absent field falls back.
      command: body.command ?? existing.command,
      url: body.url ?? existing.url,
      args: Array.isArray(body.args) ? body.args.map(String) : existing.args,
      env: body.env && typeof body.env === "object" ? body.env : existing.env,
      headers: body.headers && typeof body.headers === "object" ? body.headers : existing.headers,
    });
    await mcp.connect();
    return context.json({ items: store.listMcpServers(), status: mcp.status() });
  });

  app.delete("/mcp/servers/:id", async (context) => {
    store.deleteMcpServer(context.req.param("id"));
    await mcp.connect();
    return context.body(null, 204);
  });

  app.post("/mcp/reconnect", async (context) => {
    await mcp.connect();
    return context.json({ status: mcp.status() });
  });

  void registry;
  return app;
}

/**
 * A model row as the database wants it, from whatever a client sent.
 *
 * `kind` and `ops` are carried rather than defaulted, because dropping them made
 * two things impossible: adding an image model at all, and editing one without
 * turning it into a chat model — a toggle of `enabled` was enough to strip a
 * working ComfyUI binding. Ops are filtered to what the mode's adapter can
 * actually do, so a row cannot advertise an operation nothing will run
 * (`03-generation.md §Models grow a kind`).
 */
function normalizeModel(input: ModelInput): ModelInput {
  for (const [field, minimum] of [["contextWindow", 1024], ["maxTokens", 256]] as const) {
    if (input[field] !== undefined && (!Number.isSafeInteger(input[field]) || input[field] < minimum)) {
      throw new GenerationError(`${field} must be an integer >= ${minimum}`, "invalid_request");
    }
  }
  const mode = apiMode(input.apiMode);
  if (!mode) throw new Error(`Unknown apiMode: ${String(input.apiMode)}`);
  const kind = kindFor(input.kind, mode);
  const generates = kind === "image" || kind === "video";
  const ops = adapterOps(mode, kind, input.ops);
  if (generates && input.ops?.length && !ops.length) throw new GenerationError(`${mode} cannot run the requested operations for ${kind}`, "invalid_request");
  return {
    id: input.id,
    providerId: input.providerId,
    name: input.name || input.model,
    model: input.model,
    kind,
    ops,
    params: input.params && typeof input.params === "object" ? input.params : null,
    enabled: input.enabled !== false,
    // Nothing that cannot hold a conversation belongs in the chat switcher, and
    // nothing that holds one is offered to the agent as a thing it can call.
    pinned: generates ? false : input.pinned !== false,
    agentTool: generates ? Boolean(input.agentTool) : false,
    reasoning: generates ? false : Boolean(input.reasoning),
    input: Array.isArray(input.input) && input.input.length ? input.input : ["text"],
    contextWindow: Math.max(1024, Number(input.contextWindow) || 128000),
    maxTokens: Math.max(256, Number(input.maxTokens) || 8192),
    thinkingLevel: generates ? "off" : (input.thinkingLevel ?? "off"),
    thinkingLevelMap: generates ? null : (input.thinkingLevelMap ?? null),
    apiMode: mode,
    systemPrompt: input.systemPrompt ?? null,
    temperature: generates ? null : (input.temperature ?? null),
    topP: generates ? null : (input.topP ?? null),
    frequencyPenalty: generates ? null : (input.frequencyPenalty ?? null),
    presencePenalty: generates ? null : (input.presencePenalty ?? null),
    minP: generates ? null : (input.minP ?? null),
    pricing: input.pricing ?? null,
    compat: input.compat ?? null,
    sortOrder: input.sortOrder,
  };
}

/**
 * A pull that adds the first usable backend should also bind the empty slots.
 * Otherwise discovery stops at a row in the list, and 生图/改图 still say
 * 「按可用后端选」 until someone walks over to the dropdown.
 */
function fillEmptyDefaults(store: Store, config: Config, added: string[]) {
  const filled: { chat?: string; image?: string; edit?: string; video?: string } = {};
  if (!added.length) return filled;
  if (!config.defaultModelId()) {
    const chat = added.map((id) => store.getModel(id)).find((spec) => spec && isChatKind(spec.kind) && spec.enabled);
    if (chat) {
      config.setDefaultModelId(chat.id);
      filled.chat = chat.id;
    }
  }
  const current = config.generationDefaults();
  const next = { ...current };
  for (const id of added) {
    const spec = store.getModel(id);
    if (!spec?.enabled) continue;
    if (spec.kind === "image") {
      if (!next.imageModelId && spec.ops.includes("text_to_image")) next.imageModelId = spec.id;
      if (!next.editModelId && spec.ops.includes("image_to_image")) next.editModelId = spec.id;
    }
    if (spec.kind === "video" && !next.videoModelId) next.videoModelId = spec.id;
  }
  if (next.imageModelId !== current.imageModelId) filled.image = next.imageModelId;
  if (next.editModelId !== current.editModelId) filled.edit = next.editModelId;
  if (next.videoModelId !== current.videoModelId) filled.video = next.videoModelId;
  if (filled.image || filled.edit || filled.video) config.setGenerationDefaults(next);
  return filled;
}

/** The mode decides the kind when a client does not name one. */
function kindFor(kind: ModelKind | undefined, apiMode: ApiMode): ModelKind {
  const modes = API_MODES.find((mode) => mode.id === apiMode)?.kinds ?? ["chat"];
  if (kind && modes.includes(kind)) return kind;
  return modes[0] ?? "chat";
}

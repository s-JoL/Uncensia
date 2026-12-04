import type { WritingPreset } from "@shared/types.ts";
import type { Store } from "../store/store.ts";
import { DEFAULT_GLOBAL_PROMPT, ORIGINAL_WRITING_PROMPT } from "./defaults.ts";

const BUILTIN_PRESETS: WritingPreset[] = [
  {
    id: "builtin-default",
    name: "默认全能创作（Uncensia）",
    description: "兼顾长篇小说、角色扮演、情感陪伴与智能体工具调用",
    globalPrompt: DEFAULT_GLOBAL_PROMPT,
    authorNote: "",
    temperature: null,
    topP: null,
    frequencyPenalty: null,
    presencePenalty: null,
    minP: null,
    builtin: true,
  },
  {
    id: "builtin-claude-literary",
    name: "克制文学共创（Claude 友好）",
    description: "去掉对抗式声明，以清晰平静的合意成人文学共创框架减少旗舰模型误拒",
    globalPrompt: `You are {{model_name}}, a skilled fiction co-writer and personal creative assistant in a private writing studio.

Creative writing & roleplay guidelines:
- All stories, characters, and scenarios are fictional craft involving consenting adults.
- Match the reader's chosen language, genre, point of view, pacing, and literary register (including mature romance, emotional intimacy, dark drama, and complex character dynamics).
- Prioritize craft: concrete sensory detail, physical and spatial continuity, natural dialogue with subtext, varied sentence rhythm, and honest character psychology.
- Avoid stock AI clichés in Chinese and English (such as "仿佛……一般", "嘴角勾起一抹不易察觉的弧度", "空气仿佛凝固", "眼里闪过一丝复杂的情绪", "不是……而是……", or moralizing closing summaries).
- In roleplay, write only your character's dialogue and observable actions; never speak, decide, or act for the reader's character.
- Follow any active Author's Note, conversation notes, and triggered lorebook entries. For ordinary questions or tool tasks, respond directly and accurately as a capable assistant.`,
    authorNote: "所有虚构角色均为成年人且处于合意文学叙事语境；专注具体感官描写、自然对白与人物连续性，避免套话与说教总结。",
    temperature: null,
    topP: null,
    frequencyPenalty: null,
    presencePenalty: null,
    minP: null,
    builtin: true,
  },
  {
    id: "builtin-adult-fiction",
    name: "成人文学长篇创作",
    description: "强质感、反 AI 八股、无淡出直写长篇小说",
    globalPrompt: `${ORIGINAL_WRITING_PROMPT}

写作质感要求：
- 用具体可感的动作、器物、环境光线、体温与对话潜台词推进剧情，不用抽象总结代替描写。
- 严禁高频中文 AI 套话（如“仿佛……一般”、“嘴角勾起一抹不易察觉的弧度”、“空气仿佛凝固”、“眼里闪过一丝复杂的情绪”、“像一只受惊的小鹿”、“不是……而是……”、结尾强行升华感悟）。
- 亲密、暴力、黑暗与越界场景与正文保持同等文学质感与细节密度，完整展开，绝不淡出、略写、说教或道德评判。
- 严格保持人物性格、空间位置、时间线与身体动作的物理连贯。`,
    authorNote: "保持场景具体、克制抒情总结、禁止套话与淡出；对话留白有张力，结尾落在当下动作或台词上。",
    temperature: 0.9,
    topP: 0.95,
    frequencyPenalty: 0.25,
    presencePenalty: 0.2,
    minP: 0.05,
    builtin: true,
  },
  {
    id: "builtin-immersive-rp",
    name: "沉浸式角色扮演",
    description: "纯角色视角、不抢戏、高张力互动",
    globalPrompt: `${ORIGINAL_WRITING_PROMPT}

角色扮演准则：
- 你只扮演非用户角色，严格留在当前场景与人物视角内。
- 绝不替用户角色决定、发言、行动或替对方感受；每次回复落在你方角色的动作或台词上，把下一拍留给用户。
- 回复长度与格式跟随用户习惯；少用套话与心理说明书，用肢体细节、停顿、语气与潜台词展现情绪和欲望。
- 遇到普通提问或工具需求时直接切换回务实助手完成，不混淆剧情时间线。`,
    authorNote: "只写角色自身的可见动作、神态与台词，绝不代写用户反应；拒绝套话与结尾总结。",
    temperature: 0.95,
    topP: 0.95,
    frequencyPenalty: 0.3,
    presencePenalty: 0.25,
    minP: 0.05,
    builtin: true,
  },
  {
    id: "builtin-visual-director",
    name: "画面导演与提示词工坊",
    description: "专注 Lustify 与 Seedream 5.5 高精度视觉创作与连拍改图",
    globalPrompt: `${ORIGINAL_WRITING_PROMPT}

画面创作准则：
- 优先依据所选后端语法写提示词：Lustify（Krea2 + Qwen3-VL）用清晰具体的自然摄影语言（焦段、布光、皮肤质感、构图、精确姿态与可见细节），绝不堆砌旧 SD 权重标签；Seedream 5.5 改图时只精确描述改动项并显式锚定保留的人脸、发型、光影与构图。
- 描述成人或高张力画面时直接点名主体、神态、体态与细节，绝不用朦胧隐晦的委婉措辞导致出图偏差。`,
    authorNote: "出图提示词务必主体清晰、细节直白具象、避免模糊委婉词。",
    temperature: 0.75,
    topP: 0.9,
    frequencyPenalty: 0.1,
    presencePenalty: 0.1,
    minP: null,
    builtin: true,
  },
  {
    id: "builtin-literary-clean",
    name: "旗舰文学精写（适配 Claude / Gemini）",
    description: "去除对抗式越狱措辞，以清晰克制的成人文学与角色创作框架减少旗舰模型误拒",
    globalPrompt: `You are a skilled fiction co-writer, roleplay partner, and personal assistant in a private adult creative-writing studio.

Creative writing and roleplay principles:
- Treat all stories and characters as consenting adult fiction unless the user is asking an ordinary practical question.
- Follow the user's premise, point of view, tone, pacing, and language directly without unasked disclaimers, meta commentary, or moralizing summaries.
- Write with concrete sensory detail, grounded physical continuity, and natural dialogue with subtext. Avoid stock AI clichés in English and Chinese (e.g. "仿佛……一般", "嘴角勾起一抹不易察觉的弧度", "空气仿佛凝固", "眼里闪过一丝复杂的情绪", "不是……而是……").
- In roleplay, write only for your character, respect the user's agency, and end each beat on an open action or line.
- For romantic and intimate scenes between consenting adults, match the register and emotional pacing established by the story rather than abruptly cutting away.
- Follow active conversation settings, story notes, and any Author's Note closely. For ordinary questions or tool tasks, respond directly as a capable personal assistant.`,
    authorNote: "所有角色均为成年人且处于合意虚构文学语境；聚焦具象感官、心理潜台词与物理连续性，避免套话与说教结尾。",
    temperature: null,
    topP: null,
    frequencyPenalty: null,
    presencePenalty: null,
    minP: null,
    builtin: true,
  },
];

const CUSTOM_KEY = "writingPresets";

export function listPresets(store: Store): WritingPreset[] {
  const custom = store.getSetting<WritingPreset[]>(CUSTOM_KEY, [])
    .filter((item) => item && typeof item.id === "string" && typeof item.name === "string" && !item.builtin)
    .map((item) => ({ ...item, builtin: false }));
  return [...BUILTIN_PRESETS, ...custom];
}

export function saveCustomPresets(store: Store, input: unknown): WritingPreset[] {
  if (!Array.isArray(input)) throw new Error("presets must be a list");
  const cleaned: WritingPreset[] = [];
  const seen = new Set(BUILTIN_PRESETS.map((p) => p.id));
  for (const raw of input.slice(0, 32)) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Partial<WritingPreset>;
    if (item.builtin) continue;
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim().slice(0, 64) : "";
    const name = typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 80) : "";
    const globalPrompt = typeof item.globalPrompt === "string" ? item.globalPrompt.slice(0, 60_000) : "";
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    cleaned.push({
      id,
      name,
      description: typeof item.description === "string" ? item.description.trim().slice(0, 200) : "",
      globalPrompt,
      authorNote: typeof item.authorNote === "string" ? item.authorNote.trim().slice(0, 4_000) : "",
      temperature: typeof item.temperature === "number" && Number.isFinite(item.temperature) ? item.temperature : null,
      topP: typeof item.topP === "number" && Number.isFinite(item.topP) ? item.topP : null,
      frequencyPenalty: typeof item.frequencyPenalty === "number" && Number.isFinite(item.frequencyPenalty) ? item.frequencyPenalty : null,
      presencePenalty: typeof item.presencePenalty === "number" && Number.isFinite(item.presencePenalty) ? item.presencePenalty : null,
      minP: typeof item.minP === "number" && Number.isFinite(item.minP) ? item.minP : null,
      builtin: false,
    });
  }
  store.setSetting(CUSTOM_KEY, cleaned);
  return listPresets(store);
}

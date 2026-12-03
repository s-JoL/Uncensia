import { uiText } from "../../i18n.tsx";
import { useEffect, useState } from "react";
import type { ModelSpec, PromptDefaults, PromptSettings, WritingPreset } from "@shared/types.ts";
import { isChatKind } from "@shared/types.ts";
import { api } from "../../api.ts";
import {
  Badge,
  Button,
  Empty,
  Field,
  Input,
  Section,
  SectionBody,
  Select,
  Switch,
  Textarea,
  useAction,
  useToast,
} from "../../ui.tsx";

export function PromptsSection({ reload }: { reload: () => Promise<void> }) {
  const act = useAction();
  const toast = useToast();
  const [prompts, setPrompts] = useState<PromptSettings | null>(null);
  const [defaults, setDefaults] = useState<PromptDefaults | null>(null);
  const [models, setModels] = useState<ModelSpec[]>([]);
  const [presets, setPresets] = useState<WritingPreset[]>([]);
  const [presetName, setPresetName] = useState("");

  useEffect(() => {
    Promise.all([api.prompts(), api.promptDefaults(), api.models(), api.presets()])
      .then(([promptSettings, promptDefaults, modelList, presetList]) => {
        setPrompts(promptSettings);
        setDefaults(promptDefaults);
        setModels(modelList.items);
        setPresets(presetList.items);
      })
      .catch((error: unknown) => toast(String(error), true));
  }, [toast]);

  if (!prompts) return <Empty>{uiText("正在加载…")}</Empty>;

  const applyPreset = (preset: WritingPreset) => {
    setPrompts({ ...prompts, globalPrompt: preset.globalPrompt });
    toast(uiText("已载入预设「{0}」，点击下方保存即可生效", [preset.name]));
  };

  const saveAsPreset = async () => {
    const name = presetName.trim();
    if (!name) return;
    const custom = presets.filter((item) => !item.builtin);
    const next: WritingPreset = {
      id: `preset_${Date.now().toString(36)}`,
      name,
      description: uiText("自定义写作预设"),
      globalPrompt: prompts.globalPrompt,
      builtin: false,
    };
    const saved = await api.savePresets([...custom, next]);
    setPresets(saved.items);
    setPresetName("");
  };

  const removePreset = async (id: string) => {
    const custom = presets.filter((item) => !item.builtin && item.id !== id);
    const saved = await api.savePresets(custom);
    setPresets(saved.items);
  };

  /**
   * Putting a field back to what ships. A prompt that has been edited is
   * otherwise a one-way door: the recommended pair improves with the app, and an
   * install that saved its own copy would never see any of it.
   */
  const restore = (key: keyof PromptDefaults) => {
    if (!defaults || prompts[key] === defaults[key]) return null;
    return (
      <div className="flex justify-end">
        <Button variant="ghost" onClick={() => setPrompts({ ...prompts, [key]: defaults[key] })}>
          {uiText("恢复默认")}</Button>
      </div>
    );
  };

  return (
    <>
      <Section title={uiText("写作预设包")} hint={uiText("一键切换不同创作风格的全局立场与指令，也可把当前提示保存成自己的预设。")}>
        <SectionBody>
          <div className="grid gap-2 sm:grid-cols-2">
            {presets.map((preset) => (
              <div key={preset.id} className="flex flex-col justify-between gap-2 rounded-lg border bg-card p-3">
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-medium">{preset.name}</span>
                    {preset.builtin ? <Badge>{uiText("内置")}</Badge> : null}
                  </div>
                  {preset.description ? <p className="mt-1 text-xs text-muted-foreground">{preset.description}</p> : null}
                </div>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="secondary" onClick={() => applyPreset(preset)}>{uiText("载入")}</Button>
                  {!preset.builtin ? (
                    <Button size="sm" variant="ghost" onClick={() => void act(() => removePreset(preset.id), uiText("预设已删除"))}>{uiText("删除")}</Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <Input
              placeholder={uiText("输入新预设名称，保存当前全局提示…")}
              value={presetName}
              onChange={(event) => setPresetName(event.target.value)}
            />
            <Button
              variant="outline"
              disabled={!presetName.trim()}
              onClick={() => void act(saveAsPreset, uiText("预设已保存"))}
            >
              {uiText("存为预设")}
            </Button>
          </div>
        </SectionBody>
      </Section>

      <Section title={uiText("系统提示")} hint={uiText("全局提示在前，工具提示在后。具体怎么写、怎么出图在技能里；某一段对话的人设和进度在对话设定里。")}>
        <SectionBody>
          <Field label={uiText("全局提示")} hint={uiText("它是底色：立场、身份、对内容的态度。不要把某个角色或某类写法写死在这里，那会影响所有对话。")}>
            <Textarea
              rows={12}
              value={prompts.globalPrompt}
              onChange={(event) => setPrompts({ ...prompts, globalPrompt: event.target.value })}
            />
            {restore("globalPrompt")}
          </Field>
          <Field
            label={uiText("工具提示（支持 {0} 与 {1} 占位符）", ["{{model_name}}", "{{provider_name}}"])}
            hint={uiText("出图、改图、视频的写法在技能里按场景加载，不整段写在这里。恢复默认会换成短路由版。")}
          >
            <Textarea
              rows={18}
              value={prompts.toolPrompt}
              onChange={(event) => setPrompts({ ...prompts, toolPrompt: event.target.value })}
            />
            {restore("toolPrompt")}
          </Field>
        </SectionBody>
      </Section>

      <Section title={uiText("标题生成")}>
        <SectionBody>
          <Switch
            label={uiText("首轮结束后自动命名对话")}
            checked={prompts.titleEnabled}
            onChange={(value) => setPrompts({ ...prompts, titleEnabled: value })}
          />
          <Field label={uiText("命名使用的模型")} hint={uiText("小而快的就行")}>
            <Select
              value={prompts.titleModelId}
              options={[
                { value: "", label: uiText("跟随当前对话模型") },
                ...models
                  .filter((model) => model.enabled && isChatKind(model.kind))
                  .map((model) => ({ value: model.id, label: model.name, hint: model.providerId })),
              ]}
              onChange={(value) => setPrompts({ ...prompts, titleModelId: value })}
            />
          </Field>
        </SectionBody>
      </Section>

      <div>
        <Button
          variant="primary"
          onClick={() =>
            void act(async () => {
              setPrompts(await api.savePrompts(prompts));
              await reload();
            }, uiText("提示词已保存"))
          }
        >
          {uiText("保存全部")}</Button>
      </div>
    </>
  );
}

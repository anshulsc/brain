import { useEffect, useState } from 'react';
import { Square, Volume2 } from 'lucide-react';

import { Button } from '@/components/ui/Button';
import { Field, Select } from '@/components/ui/Field';
import { SettingsGroup, SettingsRow } from '@/components/ui/SettingsGroup';
import {
  AI_PROVIDERS,
  AI_PROVIDER_LABEL,
  AI_THINKING,
  GEMINI_VOICES,
  assistantBridge,
  bridgeError,
  latestFlash,
  type AiProvider,
  type AiThinking,
  type GeminiVoice,
} from '@/core/desktop/aiBridge';
import { useAssistantStore } from '@/features/assistant/core/store';
import { AccountsQuotaSection } from './AccountsQuotaSection';
import { MemoryList } from './MemoryList';
import { ComputerSettings } from './ComputerSettings';
import { speak, stopSpeaking } from '@/features/assistant/core/voice';

type Saved = Record<AiProvider, boolean>;

export function AssistantSettings({ saved, onChange }: { saved: Saved; onChange: () => void }) {
  const provider = useAssistantStore((s) => s.provider);
  const model = useAssistantStore((s) => s.models[s.provider]);
  const choose = useAssistantStore((s) => s.choose);
  const thinking = useAssistantStore((s) => s.thinking);
  const setThinking = useAssistantStore((s) => s.setThinking);
  const voice = useAssistantStore((s) => s.voice);
  const setVoice = useAssistantStore((s) => s.setVoice);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [models, setModels] = useState<{ provider: AiProvider; ids: string[]; error?: string } | null>(null);
  const available = saved[provider];

  useEffect(() => {
    if (!available) return;
    let live = true;
    assistantBridge()
      .models(provider)
      .then((ids) => {
        if (!live) return;
        setModels({ provider, ids });
        const flash = provider === 'gemini' ? latestFlash(ids) : '';
        if (flash && !useAssistantStore.getState().models.gemini) choose('gemini', flash);
      })
      .catch((err: unknown) => {
        if (live) setModels({ provider, ids: [], error: bridgeError(err) });
      });
    return () => { live = false; };
  }, [provider, available, choose]);

  useEffect(() => stopSpeaking, []);

  const preview = (): void => {
    if (previewing) {
      stopSpeaking();
      setPreviewing(false);
      return;
    }
    setPreviewError(null);
    setPreviewing(true);
    void speak(`Hello, this is ${voice}, your Gemini voice in Brain.`, voice)
      .catch((reason: unknown) => { setPreviewError(bridgeError(reason)); })
      .finally(() => { setPreviewing(false); });
  };

  const listed = available && models?.provider === provider ? models : null;
  const options = listed ? [...new Set([...(model ? [model] : []), ...listed.ids])] : model ? [model] : [];

  return (
    <div className="flex flex-col gap-5">
      <SettingsGroup title="Model & Reasoning" description="Choose default chat provider, live model, and thinking depth.">
        <SettingsRow>
          <div className="flex flex-col gap-3">
            <Field label="Provider">
              {(field) => (
                <Select
                  {...field}
                  value={provider}
                  options={AI_PROVIDERS}
                  onChange={(e) => { choose(e.target.value as AiProvider); }}
                />
              )}
            </Field>
            <Field
              label="Model"
              {...(listed?.error !== undefined ? { error: listed.error } : {})}
              hint={
                provider === 'kimi'
                  ? 'Uses your local Kimi Code CLI sign-in.'
                  : available
                    ? (listed ? `Live list from ${AI_PROVIDER_LABEL[provider]}.` : 'Loading live models…')
                    : 'Save an API key below to load live models.'
              }
            >
              {(field) => (
                <Select
                  {...field}
                  value={model}
                  options={options}
                  placeholder="Choose a model"
                  disabled={options.length === 0}
                  onChange={(e) => { choose(provider, e.target.value); }}
                />
              )}
            </Field>
            <Field label="Thinking" hint={provider === 'kimi' ? 'Kimi CLI manages its own reasoning.' : 'How deeply the model reasons before answering.'}>
              {(field) => (
                <Select
                  {...field}
                  value={thinking}
                  disabled={provider === 'kimi'}
                  options={AI_THINKING}
                  onChange={(e) => { setThinking(e.target.value as AiThinking); }}
                />
              )}
            </Field>
          </div>
        </SettingsRow>
      </SettingsGroup>

      <AccountsQuotaSection saved={saved} onChange={onChange} />

      <SettingsGroup title="Voice" description="Gemini Live voice for hands-free talk mode.">
        <SettingsRow>
          <Field
            label="Gemini talk voice"
            hint={`${GEMINI_VOICES.find((option) => option.id === voice)?.style ?? ''} style`}
            {...(previewError ? { error: previewError } : {})}
          >
            {(field) => (
              <div className="flex items-center gap-2">
                <Select
                  {...field}
                  value={voice}
                  options={GEMINI_VOICES.map((option) => option.id)}
                  className="min-w-0 grow"
                  onChange={(e) => {
                    stopSpeaking();
                    setPreviewing(false);
                    setPreviewError(null);
                    setVoice(e.target.value as GeminiVoice);
                  }}
                />
                <Button size="sm" disabled={!saved.gemini} onClick={preview}>
                  {previewing ? <Square size={12} /> : <Volume2 size={14} />}
                  {previewing ? 'Stop' : 'Preview'}
                </Button>
              </div>
            )}
          </Field>
        </SettingsRow>
      </SettingsGroup>

      <ComputerSettings />
      <MemoryList />
    </div>
  );
}

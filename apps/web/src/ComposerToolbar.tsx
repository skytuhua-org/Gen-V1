import { AlertTriangle, Info, Mic, Paperclip, PenLine, Plus, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import type { ModelInfo } from '../../../packages/contracts';
import type { ModelSource } from './project-model-defaults';
import { ActionMenu, type ActionMenuItem } from '../../../packages/ui-shell/ActionMenu';
import { useDesktop } from './desktop-context';
import { ModelPicker, type ModelPickerHandle, type ModelPickerProps } from './ModelPicker';
import './composer-toolbar.css';

interface VoiceResult { isFinal: boolean; length: number; [index: number]: { transcript: string } }
interface VoiceEvent { resultIndex: number; results: ArrayLike<VoiceResult> }
interface VoiceRecognition {
  continuous: boolean; interimResults: boolean; lang: string;
  onresult: ((event: VoiceEvent) => void) | null; onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null; onstart: (() => void) | null;
  start: () => void; stop: () => void; abort: () => void;
}
type VoiceConstructor = new () => VoiceRecognition;
function voiceConstructor(): VoiceConstructor | undefined {
  if (typeof window === 'undefined') return undefined;
  const browser = window as unknown as { SpeechRecognition?: VoiceConstructor; webkitSpeechRecognition?: VoiceConstructor };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

export interface ComposerToolbarProps {
  modelPickerRef?: Ref<ModelPickerHandle>;
  models: ModelInfo[];
  modelsLoading?: boolean;
  modelId: string;
  accounts?: ModelPickerProps['accounts'];
  onModelChange: (id: string) => void;
  thinkingLevel: string;
  onThinkingChange: (level: string) => void;
  planMode: boolean;
  onPlanModeChange: (plan: boolean) => void | Promise<void>;
  onAttach: () => void;
  onTranscript: (text: string) => void;
  disabled?: boolean;
  attachDisabled?: boolean;
  working?: boolean;
  onModelSettings?: () => void;
  modelSource?: ModelSource;
  modelProjectColor?: string;
  modelProjectName?: string;
  context?: ReactNode;
  trailing?: ReactNode;
}

/** One-line model-provenance notices above the composer toolbar (#1481 §6.3). */
export function ComposerModelNotice({ failed, onRetry, source, reasoningDropped, projectName, droppedLevel, modelName, unavailableModelId, selectionUnavailable, dismissed, onChooseModel, onEditProjectDefaults, onDismiss }: { failed?: boolean; onRetry?: () => void; source?: ModelSource; reasoningDropped?: boolean; projectName?: string; droppedLevel?: string; modelName: string; unavailableModelId?: string; selectionUnavailable?: boolean; dismissed?: boolean; onChooseModel: () => void; onEditProjectDefaults?: () => void; onDismiss: () => void }) {
  if (failed) return <div className="composer-model-notice" role="status"><AlertTriangle size={14} aria-hidden="true" /><span>Models could not be loaded.</span>{onRetry && <button type="button" className="composer-model-notice-action" onClick={onRetry}>Try again</button>}</div>;
  if (source === 'project-unavailable') return <div className="composer-model-notice" role="status"><AlertTriangle size={14} aria-hidden="true" /><span>{`${projectName ?? 'Project'}'s default model isn't available with your selected accounts. Choose a model to send.`}</span><button type="button" className="composer-model-notice-action" onClick={onChooseModel}>Choose model</button>{onEditProjectDefaults && <button type="button" className="composer-model-notice-action" onClick={onEditProjectDefaults}>Edit project defaults</button>}</div>;
  if (unavailableModelId && selectionUnavailable) return <div className="composer-model-notice" role="status"><AlertTriangle size={14} aria-hidden="true" /><span>{`${unavailableModelId.split('/').at(-1)} is not available with your accounts.`}</span><button type="button" className="composer-model-notice-action" onClick={onChooseModel}>Choose model</button></div>;
  if (unavailableModelId && !dismissed) return <div className="composer-model-notice composer-model-notice-info" role="status"><Info size={14} aria-hidden="true" /><span>{`${unavailableModelId.split('/').at(-1)} is not available with your accounts, so this chat uses ${modelName}.`}</span><button type="button" className="composer-model-notice-action" onClick={onChooseModel}>Choose model</button><button type="button" className="composer-model-notice-action" aria-label="Dismiss" onClick={onDismiss}><X size={13} aria-hidden="true" /></button></div>;
  if (source === 'project' && reasoningDropped && !dismissed) return <div className="composer-model-notice composer-model-notice-info" role="status"><Info size={14} aria-hidden="true" /><span>{`${modelName} doesn't offer ${droppedLevel} reasoning, so it uses the model default.`}</span><button type="button" className="composer-model-notice-action" aria-label="Dismiss" onClick={onDismiss}><X size={13} aria-hidden="true" /></button></div>;
  return null;
}

export function ComposerToolbar({ modelPickerRef, models, modelsLoading, modelId, accounts, onModelChange, thinkingLevel, onThinkingChange, planMode, onPlanModeChange, onAttach, onTranscript, disabled = false, attachDisabled = false, working = false, onModelSettings, modelSource, modelProjectColor, modelProjectName, context, trailing }: ComposerToolbarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const session = useRef<{ recognition: VoiceRecognition; epoch: number; seen: Set<number> } | null>(null);
  const epoch = useRef(0);
  const transcript = useRef(onTranscript);
  transcript.current = onTranscript;
  // The Windows app does not hand the microphone to its window.
  const desktop = useDesktop(), Voice = desktop ? undefined : voiceConstructor();
  const locked = disabled || working;

  function revoke() {
    const previous = session.current;
    session.current = null;
    epoch.current++;
    previous?.recognition.abort();
  }
  useLayoutEffect(() => () => { revoke(); }, []);
  useLayoutEffect(() => { if (locked) { revoke(); setListening(false); } }, [locked]);

  function startVoice() {
    if (locked || !Voice) return;
    if (session.current) { session.current.recognition.stop(); return; }
    setError('');
    const recognition = new Voice();
    const current = { recognition, epoch: ++epoch.current, seen: new Set<number>() };
    session.current = current;
    const owns = () => session.current === current && epoch.current === current.epoch;
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = navigator.language;
    recognition.onstart = () => { if (owns()) setListening(true); };
    recognition.onresult = event => {
      if (!owns()) return;
      for (let index = event.resultIndex; index < event.results.length; index++) {
        const result = event.results[index];
        if (!result?.isFinal || current.seen.has(index)) continue;
        current.seen.add(index);
        const text = result[0]?.transcript.trim();
        if (text) transcript.current(text);
      }
    };
    recognition.onerror = event => {
      if (!owns()) return;
      setError(event.error === 'not-allowed' ? 'Allow microphone access to use voice input.' : event.error === 'no-speech' ? 'No speech detected. Try again.' : 'Voice input stopped. Try again.');
    };
    recognition.onend = () => { if (owns()) { session.current = null; setListening(false); } };
    try { recognition.start(); setListening(true); }
    catch { revoke(); setListening(false); setError('Voice input could not start. Try again.'); }
  }

  const menuItems: ActionMenuItem[] = [
    {
      id: 'attach',
      label: 'Attach files',
      icon: <Paperclip size={14} aria-hidden="true" />,
      disabled: attachDisabled,
      onSelect: onAttach,
    },
    {
      id: 'plan',
      label: 'Plan mode',
      icon: <PenLine size={14} aria-hidden="true" />,
      checked: planMode,
      disabled: locked,
      title: locked ? 'Wait until the agent is done' : undefined,
      onSelect: () => { void onPlanModeChange(!planMode); },
    },
    ...(Voice ? [{
      id: 'voice',
      label: listening ? 'Stop voice input' : 'Voice input',
      icon: <Mic size={14} aria-hidden="true" />,
      checked: listening,
      disabled: locked,
      title: locked ? 'Wait until the agent is done' : listening ? 'Stop listening' : 'Dictate into your draft',
      onSelect: startVoice,
    }] : []),
  ];

  return <div className="composer-toolbar">
    <div className="composer-footer-main">
      <div className="composer-toolbar-left">
        <ActionMenu
          label={listening ? 'Add to message (listening)' : 'Add to message'}
          icon={<Plus size={17} aria-hidden="true" />}
          iconOnly
          open={menuOpen}
          onOpenChange={setMenuOpen}
          items={menuItems}
          menuWidth={216}
          align="start"
          triggerClassName={`icon-button attach-button${listening ? ' is-listening' : ''}`}
          menuClassName="composer-add-menu"
        />
        {listening && <span className="composer-plan-chip">
          <Mic size={12} aria-hidden="true" />
          <span role="status">Listening</span>
          <button type="button" className="composer-plan-chip-remove" aria-label="Stop voice input" title="Stop listening" onClick={startVoice}>
            <X size={12} aria-hidden="true" />
          </button>
        </span>}
        {planMode && <span className="composer-plan-chip">
          <PenLine size={12} aria-hidden="true" />
          <span>Plan</span>
          <button
            type="button"
            className="composer-plan-chip-remove"
            aria-label="Turn off Plan mode"
            title={locked ? 'Wait until the agent is done' : 'Switch back to Build mode'}
            disabled={locked}
            onClick={() => { void onPlanModeChange(false); }}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </span>}
      </div>
      <div className="composer-toolbar-right">
        {context}
        <ModelPicker
          ref={modelPickerRef}
          models={models}
          loading={modelsLoading}
          modelId={modelId}
          accounts={accounts}
          thinkingLevel={thinkingLevel}
          onThinkingChange={onThinkingChange}
          disabled={locked}
          onChange={onModelChange}
          onOpenSettings={onModelSettings}
          source={modelSource}
          projectColor={modelProjectColor}
          projectName={modelProjectName}
        />
        {trailing}
      </div>
    </div>
    {error && <div className="composer-toolbar-error" role="status">{error}<button type="button" className="composer-dismiss" aria-label="Dismiss composer error" onClick={() => setError('')}><X size={14} aria-hidden="true" /></button></div>}
  </div>;
}

'use client';

import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Trade } from '@/lib/core/types';
import {
  clearAllDbData,
  getBrowserDb,
  getSettingsFromDb,
  saveSettingsInDb,
} from '@/lib/db/schema';
import { STRINGS } from '@/lib/i18n/strings';
import {
  DEFAULT_APP_SETTINGS,
  getBrowserLocalStore,
  SUPPORTED_STT_LANGS,
  type AppSettings,
  type VoiceSpeed,
} from '@/lib/store/local-store';
import type { SttLang } from '@/lib/voice/types';
import {
  getPwaInstallState,
  promptPwaInstall,
  subscribePwaInstall,
} from '@/lib/voice/pwa-install';
import { buildWisprFlowDictionaryText } from '@/lib/voice/wispr-dictionary';
import { Toast } from '@/components/Toast';

const TRADE_OPTIONS: Trade[] = [
  'ac',
  'electrician',
  'plumber',
  'carpenter',
  'bike',
  'other',
];

const SPEED_OPTIONS: Array<{ value: VoiceSpeed; label: string }> = [
  { value: 1, label: STRINGS.settings.speedSlow },
  { value: 1.05, label: STRINGS.settings.speedNormal },
  { value: 1.1, label: STRINGS.settings.speedFast },
];

const noopSubscribe = () => () => undefined;

export default function SettingsPage() {
  const store = useMemo(() => getBrowserLocalStore(), []);
  const db = useMemo(() => getBrowserDb(), []);
  const isHydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
  const [localSettings, setLocalSettings] = useState<AppSettings | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pwaState, setPwaState] = useState(() => getPwaInstallState());

  useEffect(() => {
    let active = true;
    void getSettingsFromDb(db, store.getSettings()).then((dbCfg) => {
      if (!active) return;
      setLocalSettings(dbCfg);
      store.saveSettings(dbCfg);
    });
    const unsub = subscribePwaInstall(() => {
      setPwaState(getPwaInstallState());
    });
    return () => {
      active = false;
      unsub();
    };
  }, [db, store]);

  const settings = isHydrated
    ? (localSettings ?? store.getSettings())
    : DEFAULT_APP_SETTINGS;

  const updateAndSave = useCallback(
    (patch: Partial<AppSettings>) => {
      const current = localSettings ?? store.getSettings();
      const saved = store.saveSettings({ ...current, ...patch });
      setLocalSettings(saved);
      void saveSettingsInDb(db, saved);
    },
    [db, localSettings, store],
  );

  const handleCopyDictionary = async () => {
    const text = buildWisprFlowDictionaryText(settings.defaultTrade);
    try {
      await navigator.clipboard.writeText(text);
      setToast(STRINGS.settings.wisprCopied);
      setTimeout(() => setToast(null), 2500);
    } catch {
      setToast(STRINGS.spike.copyFailed);
      setTimeout(() => setToast(null), 2500);
    }
  };

  const handleInstallPwa = async () => {
    const outcome = await promptPwaInstall();
    setPwaState(getPwaInstallState());
    if (outcome === 'unavailable') {
      setToast(STRINGS.settings.installUnavailable);
      setTimeout(() => setToast(null), 2500);
    }
  };

  const handleDeleteAll = async () => {
    await clearAllDbData(db);
    store.clearAll();
    setLocalSettings(store.getSettings());
    setConfirmDelete(false);
    setToast(STRINGS.settings.deletedToast);
    setTimeout(() => setToast(null), 2500);
  };

  return (
    <div className="flex flex-col gap-4 pb-8">
      <header className="flex items-center justify-between gap-2 border-b-2 border-[#9AA3B5] pb-3">
        <h1 className="text-[24px] font-extrabold text-[#14329E]">
          {STRINGS.settings.title}
        </h1>
        <Link
          href="/"
          className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#14329E] bg-white px-4 text-base font-bold text-[#14329E]"
        >
          {STRINGS.settings.backHome}
        </Link>
      </header>

      {toast ? <Toast message={toast} tone="success" /> : null}

      {/* Worker Profile */}
      <section className="flex flex-col gap-3 rounded-xl border-2 border-[#14329E] bg-white p-4">
        <h2 className="text-[18px] font-extrabold text-[#14329E]">
          {STRINGS.settings.profileSection}
        </h2>

        <label className="flex flex-col gap-1 text-sm font-bold text-[#14329E]">
          <span>{STRINGS.settings.workerName}</span>
          <input
            type="text"
            value={settings.workerName}
            onChange={(e) => updateAndSave({ workerName: e.target.value })}
            className="min-h-[56px] rounded-xl border-2 border-[#9AA3B5] bg-[#EEF1F7] px-3 text-base font-bold text-[#14329E] focus:border-[#14329E] focus:outline-none"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm font-bold text-[#14329E]">
          <span>{STRINGS.settings.businessName}</span>
          <input
            type="text"
            value={settings.businessName}
            onChange={(e) => updateAndSave({ businessName: e.target.value })}
            className="min-h-[56px] rounded-xl border-2 border-[#9AA3B5] bg-[#EEF1F7] px-3 text-base font-bold text-[#14329E] focus:border-[#14329E] focus:outline-none"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm font-bold text-[#14329E]">
          <span>{STRINGS.settings.workerPhone}</span>
          <input
            type="tel"
            inputMode="numeric"
            value={settings.workerPhone}
            onChange={(e) => updateAndSave({ workerPhone: e.target.value })}
            className="tabular-nums min-h-[56px] rounded-xl border-2 border-[#9AA3B5] bg-[#EEF1F7] px-3 text-base font-bold text-[#14329E] focus:border-[#14329E] focus:outline-none"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm font-bold text-[#14329E]">
          <span>{STRINGS.settings.workerUpiId}</span>
          <input
            type="text"
            data-testid="settings-upi-input"
            value={settings.workerUpiId ?? ''}
            placeholder={STRINGS.settings.workerUpiPlaceholder}
            onChange={(e) => updateAndSave({ workerUpiId: e.target.value })}
            className="min-h-[56px] rounded-xl border-2 border-[#9AA3B5] bg-[#EEF1F7] px-3 text-base font-bold text-[#14329E] focus:border-[#14329E] focus:outline-none"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm font-bold text-[#14329E]">
          <span>{STRINGS.settings.defaultTrade}</span>
          <select
            value={settings.defaultTrade}
            onChange={(e) =>
              updateAndSave({ defaultTrade: e.target.value as Trade })
            }
            className="min-h-[56px] rounded-xl border-2 border-[#9AA3B5] bg-[#EEF1F7] px-3 text-base font-bold text-[#14329E] focus:border-[#14329E] focus:outline-none"
          >
            {TRADE_OPTIONS.map((t) => (
              <option key={t} value={t}>
                {STRINGS.trades[t]}
              </option>
            ))}
          </select>
        </label>
      </section>

      {/* Voice & Input Settings */}
      <section className="flex flex-col gap-3 rounded-xl border-2 border-[#14329E] bg-white p-4">
        <h2 className="text-[18px] font-extrabold text-[#14329E]">
          {STRINGS.settings.voiceSection}
        </h2>

        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-bold text-[#14329E]">
            {STRINGS.settings.inputMode}
          </span>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <button
              type="button"
              onClick={() => updateAndSave({ inputMode: 'webspeech' })}
              className={`min-h-[56px] cursor-pointer rounded-xl border-2 px-3 text-sm font-extrabold transition-colors ${
                settings.inputMode === 'webspeech'
                  ? 'border-[#14329E] bg-[#14329E] text-white'
                  : 'border-[#9AA3B5] bg-[#EEF1F7] text-[#14329E]'
              }`}
            >
              {STRINGS.settings.inputWebSpeech}
            </button>
            <button
              type="button"
              onClick={() => updateAndSave({ inputMode: 'recorded' })}
              className={`min-h-[56px] cursor-pointer rounded-xl border-2 px-3 text-sm font-extrabold transition-colors ${
                settings.inputMode === 'recorded'
                  ? 'border-[#14329E] bg-[#14329E] text-white'
                  : 'border-[#9AA3B5] bg-[#EEF1F7] text-[#14329E]'
              }`}
            >
              {STRINGS.settings.inputWhisperHd}
            </button>
            <button
              type="button"
              onClick={() => updateAndSave({ inputMode: 'flowfield' })}
              className={`min-h-[56px] cursor-pointer rounded-xl border-2 px-3 text-sm font-extrabold transition-colors ${
                settings.inputMode === 'flowfield'
                  ? 'border-[#14329E] bg-[#14329E] text-white'
                  : 'border-[#9AA3B5] bg-[#EEF1F7] text-[#14329E]'
              }`}
            >
              {STRINGS.settings.inputFlow}
            </button>
          </div>
          <p className="text-sm font-medium text-[#14329E]">
            {STRINGS.settings.inputModeHint}
          </p>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-bold text-[#14329E]">
            {STRINGS.settings.voiceSpeed}
          </span>
          <div className="grid grid-cols-3 gap-2">
            {SPEED_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => updateAndSave({ voiceSpeed: opt.value })}
                className={`tabular-nums min-h-[56px] rounded-xl border-2 px-3 text-base font-extrabold ${
                  settings.voiceSpeed === opt.value
                    ? 'border-[#14329E] bg-[#14329E] text-white'
                    : 'border-[#9AA3B5] bg-[#EEF1F7] text-[#14329E]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={Boolean(settings.ttsNumberWords)}
          onClick={() =>
            updateAndSave({ ttsNumberWords: !settings.ttsNumberWords })
          }
          className="flex min-h-[56px] items-center justify-between gap-3 rounded-xl border-2 border-[#9AA3B5] bg-[#EEF1F7] px-3.5 py-2 text-left"
        >
          <div>
            <p className="text-base font-bold text-[#14329E]">
              {STRINGS.settings.ttsNumberWords}
            </p>
            <p className="text-sm font-medium text-[#14329E]">
              {STRINGS.settings.ttsNumberWordsHint}
            </p>
          </div>
          <span
            className={`shrink-0 rounded-full px-3 py-1 text-sm font-extrabold ${
              settings.ttsNumberWords
                ? 'bg-[#0B7A4B] text-white'
                : 'bg-white text-[#14329E]'
            }`}
          >
            {settings.ttsNumberWords
              ? STRINGS.settings.toggleOn
              : STRINGS.settings.toggleOff}
          </span>
        </button>

        <button
          type="button"
          role="switch"
          aria-checked={settings.demoMode}
          onClick={() => updateAndSave({ demoMode: !settings.demoMode })}
          className="flex min-h-[56px] items-center justify-between gap-3 rounded-xl border-2 border-[#9AA3B5] bg-[#EEF1F7] px-3.5 py-2 text-left"
        >
          <div>
            <p className="text-base font-bold text-[#14329E]">
              {STRINGS.settings.demoMode}
            </p>
            <p className="text-sm font-medium text-[#14329E]">
              {STRINGS.settings.demoModeHint}
            </p>
          </div>
          <span
            className={`shrink-0 rounded-full px-3 py-1 text-sm font-extrabold ${
              settings.demoMode
                ? 'bg-[#0B7A4B] text-white'
                : 'bg-white text-[#14329E]'
            }`}
          >
            {settings.demoMode
              ? STRINGS.settings.toggleOn
              : STRINGS.settings.toggleOff}
          </span>
        </button>

        <label className="flex flex-col gap-1 text-sm font-bold text-[#14329E]">
          <span>{STRINGS.settings.preferredLang}</span>
          <select
            data-testid="settings-lang-select"
            value={settings.preferredLang}
            onChange={(e) =>
              updateAndSave({ preferredLang: e.target.value as SttLang })
            }
            className="min-h-[56px] rounded-xl border-2 border-[#9AA3B5] bg-[#EEF1F7] px-3 text-base font-bold text-[#14329E] focus:border-[#14329E] focus:outline-none"
          >
            {SUPPORTED_STT_LANGS.map((code) => (
              <option key={code} value={code}>
                {`${STRINGS.languages[code].short} · ${STRINGS.languages[code].name}`}
              </option>
            ))}
          </select>
        </label>
      </section>

      {/* Wispr Flow Dictionary */}
      <section className="flex flex-col gap-3 rounded-xl border-2 border-[#14329E] bg-[#FFF2A8] p-4">
        <h2 className="text-[18px] font-extrabold text-[#14329E]">
          {STRINGS.settings.wisprSection}
        </h2>
        <p className="text-base font-medium text-[#14329E]">
          {STRINGS.settings.wisprDesc}
        </p>
        <button
          type="button"
          data-testid="copy-wispr-dict-btn"
          onClick={() => void handleCopyDictionary()}
          className="flex min-h-[56px] w-full items-center justify-center rounded-xl bg-[#14329E] px-4 text-base font-extrabold text-white active:opacity-90"
        >
          {STRINGS.settings.wisprCopyBtn}
        </button>
      </section>

      {/* PWA Install */}
      {(pwaState.installed || pwaState.installPromptAvailable) ? (
        <section className="flex flex-col gap-2 rounded-xl border-2 border-[#14329E] bg-white p-4">
          <h2 className="text-[18px] font-extrabold text-[#14329E]">
            {STRINGS.settings.installSection}
          </h2>
          {pwaState.installed ? (
            <p className="text-base font-bold text-[#0B7A4B]">
              {`✓ ${STRINGS.settings.installInstalled}`}
            </p>
          ) : (
            <button
              type="button"
              data-testid="install-pwa-btn"
              onClick={() => void handleInstallPwa()}
              className="flex min-h-[56px] w-full items-center justify-center rounded-xl bg-[#0B7A4B] px-4 text-base font-extrabold text-white"
            >
              {STRINGS.settings.installBtn}
            </button>
          )}
        </section>
      ) : null}

      {/* Impact & Diagnostics */}
      <div className="flex flex-col gap-2.5">
        <Link
          href="/impact"
          data-testid="settings-impact-link"
          className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#14329E] bg-[#FFF2A8] px-4 text-base font-extrabold text-[#14329E]"
        >
          {STRINGS.settings.impactLink}
        </Link>
        <Link
          href="/spike"
          className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#14329E] bg-white px-4 text-base font-bold text-[#14329E]"
        >
          {STRINGS.settings.diagnosticsLink}
        </Link>
      </div>

      {/* Privacy & Delete All */}
      <section className="flex flex-col gap-3 rounded-xl border-2 border-[#B3121F] bg-white p-4">
        <h2 className="text-[18px] font-extrabold text-[#B3121F]">
          {STRINGS.settings.privacySection}
        </h2>
        <p className="text-base font-medium text-[#14329E]">
          {STRINGS.settings.privacyNote}
        </p>

        {!confirmDelete ? (
          <button
            type="button"
            data-testid="delete-all-btn"
            onClick={() => setConfirmDelete(true)}
            className="flex min-h-[56px] w-full items-center justify-center rounded-xl border-2 border-[#B3121F] bg-white px-4 text-base font-extrabold text-[#B3121F]"
          >
            {STRINGS.settings.deleteAllBtn}
          </button>
        ) : (
          <div className="flex flex-col gap-2.5 rounded-xl border-2 border-[#B3121F] bg-[#FFF2A8] p-3">
            <p className="text-base font-extrabold text-[#B3121F]">
              {STRINGS.settings.deleteConfirmPrompt}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-testid="confirm-delete-all-btn"
                onClick={() => void handleDeleteAll()}
                className="flex min-h-[56px] items-center justify-center rounded-xl bg-[#B3121F] px-3 text-base font-extrabold text-white"
              >
                {STRINGS.settings.deleteConfirmYes}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="flex min-h-[56px] items-center justify-center rounded-xl border-2 border-[#14329E] bg-white px-3 text-base font-bold text-[#14329E]"
              >
                {STRINGS.settings.deleteConfirmNo}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

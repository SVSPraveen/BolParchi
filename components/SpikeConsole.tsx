'use client';

import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CompositionEvent,
} from 'react';
import { STRINGS } from '@/lib/i18n/strings';
import type {
  BrowserSpeechRecognition,
  BrowserSpeechRecognitionConstructor,
  BrowserSpeechRecognitionErrorEvent,
  BrowserSpeechRecognitionEvent,
  NavigatorWithStandalone,
  WindowWithSpeech,
} from '@/lib/voice/browser-types';
import {
  getPwaInstallState,
  initPwaInstallListener,
  promptPwaInstall,
  subscribePwaInstall,
} from '@/lib/voice/pwa-install';

interface SpeechResultRecord {
  id: string;
  lang: string;
  transcript: string;
  confidence: number | null;
  elapsedFromStartMs: number;
  elapsedFromSpeechEndMs: number | null;
}

interface VoiceOption {
  name: string;
  lang: string;
  localService: boolean;
  defaultVoice: boolean;
}

interface TtsRunRecord {
  id: string;
  variant: 'devanagari' | 'roman';
  voiceName: string;
  voiceLang: string;
  rate: number;
  startLatencyMs: number | null;
  durationMs: number | null;
  status: 'spoken' | 'error';
  detail: string;
}

interface InputProbeEvent {
  id: string;
  eventType: string;
  inputType: string;
  data: string | null;
  length: number;
  deltaChars: number;
  deltaMs: number;
  inputGapMs: number | null;
  isComposing: boolean;
}

interface EnvCapabilities {
  ready: boolean;
  isSecureContext: boolean;
  online: boolean;
  userAgent: string;
  standalone: boolean;
  speechRecognition: boolean;
  speechSynthesis: boolean;
  mediaRecorder: boolean;
  serviceWorker: boolean;
  vibrate: boolean;
  wakeLock: boolean;
}

interface SwProbeState {
  supported: boolean;
  registrationScope: string | null;
  activeState: string | null;
  controllerScript: string | null;
  cacheKeys: string[];
  manifestStatus: string;
  installPromptAvailable: boolean;
  installed: boolean;
  error: string | null;
}

const DEFAULT_ENV: EnvCapabilities = {
  ready: false,
  isSecureContext: false,
  online: true,
  userAgent: '',
  standalone: false,
  speechRecognition: false,
  speechSynthesis: false,
  mediaRecorder: false,
  serviceWorker: false,
  vibrate: false,
  wakeLock: false,
};

const CONFLICT_SPEECH_ERRORS = new Set([
  'audio-capture',
  'aborted',
  'not-allowed',
  'service-not-allowed',
]);

function getSpeechRecognitionCtor(): BrowserSpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as WindowWithSpeech;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function chooseMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

function nowTimeStamp(): string {
  return new Date().toISOString().slice(11, 23);
}

export function SpikeConsole() {
  const [env, setEnv] = useState<EnvCapabilities>(DEFAULT_ENV);
  const [copyBanner, setCopyBanner] = useState<string | null>(null);

  // Probe 1: SpeechRecognition
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const p1StartTimeRef = useRef<number>(0);
  const p1SpeechEndTimeRef = useRef<number | null>(null);
  const [p1ListeningLang, setP1ListeningLang] = useState<'hi-IN' | 'en-IN' | null>(null);
  const [p1Interim, setP1Interim] = useState('');
  const [p1Results, setP1Results] = useState<SpeechResultRecord[]>([]);
  const [p1Logs, setP1Logs] = useState<string[]>([]);

  // Probe 2: speechSynthesis
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [selectedVoiceKey, setSelectedVoiceKey] = useState<string>('auto');
  const [ttsRate, setTtsRate] = useState<number>(1.05);
  const [ttsSpeaking, setTtsSpeaking] = useState<boolean>(false);
  const [ttsRuns, setTtsRuns] = useState<TtsRunRecord[]>([]);

  // Probe 3: Simultaneous MediaRecorder + SpeechRecognition
  const p3SessionIdRef = useRef<number>(0);
  const p3RecorderRef = useRef<MediaRecorder | null>(null);
  const p3StreamRef = useRef<MediaStream | null>(null);
  const p3RecognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const p3ChunksRef = useRef<Blob[]>([]);
  const p3AudioUrlRef = useRef<string | null>(null);
  const [p3Running, setP3Running] = useState<boolean>(false);
  const [p3Status, setP3Status] = useState<'idle' | 'running' | 'done' | 'conflict'>('idle');
  const [p3Logs, setP3Logs] = useState<string[]>([]);
  const [p3AudioUrl, setP3AudioUrl] = useState<string | null>(null);
  const [p3Stats, setP3Stats] = useState<{
    mimeType: string;
    chunks: number;
    bytes: number;
    trackSettings: string;
    recognitionResults: string[];
    recognitionErrors: string[];
  }>({
    mimeType: '',
    chunks: 0,
    bytes: 0,
    trackSettings: '',
    recognitionResults: [],
    recognitionErrors: [],
  });

  // Probe 4: Wispr Flow textarea probe
  const flowTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [flowText, setFlowText] = useState('');
  const [flowEvents, setFlowEvents] = useState<InputProbeEvent[]>([]);
  const [flowSettled, setFlowSettled] = useState(false);
  const lastFlowLenRef = useRef<number>(0);
  const lastFlowTimeRef = useRef<number>(0);
  const lastFlowInputTimeRef = useRef<number>(0);
  const flowSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Probe 5: SW + Install Prompt
  const [swState, setSwState] = useState<SwProbeState>(() => ({
    supported: false,
    registrationScope: null,
    activeState: null,
    controllerScript: null,
    cacheKeys: [],
    manifestStatus: STRINGS.spike.p5.uncheckedStatus,
    installPromptAvailable: false,
    installed: false,
    error: null,
  }));

  // Probe 6: Vibrate + Wake Lock
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const [vibrateLog, setVibrateLog] = useState<string[]>([]);
  const [wakeActive, setWakeActive] = useState(false);
  const [wakeLog, setWakeLog] = useState<string[]>([]);

  const appendP1Log = useCallback((line: string) => {
    setP1Logs((prev) => [`${nowTimeStamp()} ${line}`, ...prev].slice(0, 25));
  }, []);

  const appendP3Log = useCallback((line: string) => {
    setP3Logs((prev) => [`${nowTimeStamp()} ${line}`, ...prev].slice(0, 30));
  }, []);

  const refreshVoices = useCallback(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const list = window.speechSynthesis.getVoices().map((v) => ({
      name: v.name,
      lang: v.lang,
      localService: v.localService,
      defaultVoice: v.default,
    }));
    setVoices(list);
  }, []);

  const readCacheKeys = useCallback(async (): Promise<string[]> => {
    if (typeof window === 'undefined' || !('caches' in window)) return [];
    try {
      return await caches.keys();
    } catch {
      return [];
    }
  }, []);

  const syncSwRegistrationSnapshot = useCallback(
    async (reg: ServiceWorkerRegistration, manifestStatus?: string) => {
      const cacheKeys = await readCacheKeys();
      const activeWorker = reg.active ?? reg.waiting ?? reg.installing;
      const installState = getPwaInstallState();
      setSwState((prev) => ({
        ...prev,
        supported: true,
        registrationScope: reg.scope,
        activeState: activeWorker?.state ?? STRINGS.spike.p5.registeredNoWorker,
        controllerScript: navigator.serviceWorker.controller?.scriptURL ?? null,
        cacheKeys,
        manifestStatus: manifestStatus ?? prev.manifestStatus,
        installPromptAvailable: installState.installPromptAvailable,
        installed: prev.installed || installState.installed,
        error: null,
      }));
    },
    [readCacheKeys],
  );

  const checkServiceWorkerAndPwa = useCallback(async () => {
    if (typeof window === 'undefined') return;
    const swSupported = 'serviceWorker' in navigator;
    let manifestStatus: string = STRINGS.spike.p5.uncheckedStatus;

    try {
      const res = await fetch('/manifest.webmanifest', { cache: 'no-store' });
      manifestStatus = `${res.status} ${res.statusText}`;
    } catch (err) {
      manifestStatus = `fetch error: ${err instanceof Error ? err.message : String(err)}`;
    }

    if (!swSupported) {
      const cacheKeys = await readCacheKeys();
      const installState = getPwaInstallState();
      setSwState((prev) => ({
        ...prev,
        supported: false,
        manifestStatus,
        cacheKeys,
        installPromptAvailable: installState.installPromptAvailable,
        installed: prev.installed || installState.installed,
      }));
      return;
    }

    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await syncSwRegistrationSnapshot(reg, manifestStatus);

      const pendingWorker = reg.installing ?? reg.waiting;
      if (pendingWorker) {
        const onStateChange = () => {
          void syncSwRegistrationSnapshot(reg, manifestStatus);
          if (pendingWorker.state === 'activated' || pendingWorker.state === 'redundant') {
            pendingWorker.removeEventListener('statechange', onStateChange);
          }
        };
        pendingWorker.addEventListener('statechange', onStateChange);
      }

      if (window.isSecureContext) {
        void navigator.serviceWorker.ready.then((readyReg) => {
          void syncSwRegistrationSnapshot(readyReg, manifestStatus);
        });
      }
    } catch (err) {
      const cacheKeys = await readCacheKeys();
      setSwState((prev) => ({
        ...prev,
        supported: true,
        manifestStatus,
        cacheKeys,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }, [readCacheKeys, syncSwRegistrationSnapshot]);

  // Initialize environment capabilities & browser event listeners
  useEffect(() => {
    let cancelled = false;
    initPwaInstallListener();

    async function init() {
      await Promise.resolve();
      if (cancelled || typeof window === 'undefined') return;

      const navStandalone = (navigator as NavigatorWithStandalone).standalone === true;
      const standalone =
        window.matchMedia('(display-mode: standalone)').matches || navStandalone;
      const installState = getPwaInstallState();

      setEnv({
        ready: true,
        isSecureContext: window.isSecureContext,
        online: navigator.onLine,
        userAgent: navigator.userAgent,
        standalone,
        speechRecognition: getSpeechRecognitionCtor() !== null,
        speechSynthesis: 'speechSynthesis' in window,
        mediaRecorder:
          typeof MediaRecorder !== 'undefined' &&
          Boolean(navigator.mediaDevices?.getUserMedia),
        serviceWorker: 'serviceWorker' in navigator,
        vibrate: typeof navigator.vibrate === 'function',
        wakeLock: 'wakeLock' in navigator,
      });

      setSwState((prev) => ({
        ...prev,
        installed: standalone || installState.installed,
        installPromptAvailable: installState.installPromptAvailable,
      }));
      refreshVoices();
      await checkServiceWorkerAndPwa();
    }

    void init();

    const handleOnline = () => setEnv((prev) => ({ ...prev, online: true }));
    const handleOffline = () => setEnv((prev) => ({ ...prev, online: false }));
    const handleVoicesChanged = () => refreshVoices();
    const unsubscribeInstall = subscribePwaInstall(() => {
      const next = getPwaInstallState();
      setSwState((prev) => ({
        ...prev,
        installPromptAvailable: next.installPromptAvailable,
        installed: prev.installed || next.installed,
      }));
    });
    const handleControllerChange = () => {
      if (!('serviceWorker' in navigator)) return;
      void navigator.serviceWorker.getRegistration('/').then((reg) => {
        if (reg) {
          void syncSwRegistrationSnapshot(reg);
        }
      });
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    if ('speechSynthesis' in window) {
      window.speechSynthesis.addEventListener('voiceschanged', handleVoicesChanged);
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);
    }

    return () => {
      cancelled = true;
      unsubscribeInstall();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if ('speechSynthesis' in window) {
        window.speechSynthesis.removeEventListener('voiceschanged', handleVoicesChanged);
        activeUtteranceRef.current = null;
        window.speechSynthesis.cancel();
      }
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      }
      if (flowSettleTimerRef.current) {
        clearTimeout(flowSettleTimerRef.current);
      }
      const p1Rec = recognitionRef.current;
      recognitionRef.current = null;
      p1Rec?.abort();

      p3SessionIdRef.current += 1;
      const p3Rec = p3RecognitionRef.current;
      p3RecognitionRef.current = null;
      p3Rec?.abort();

      if (p3RecorderRef.current && p3RecorderRef.current.state !== 'inactive') {
        p3RecorderRef.current.stop();
      }
      p3StreamRef.current?.getTracks().forEach((track) => track.stop());
      p3StreamRef.current = null;
      if (p3AudioUrlRef.current) {
        URL.revokeObjectURL(p3AudioUrlRef.current);
        p3AudioUrlRef.current = null;
      }
      void wakeLockRef.current?.release();
    };
  }, [checkServiceWorkerAndPwa, refreshVoices, syncSwRegistrationSnapshot]);

  // Probe 1 handlers
  const stopProbe1 = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  const startProbe1 = useCallback(
    (lang: 'hi-IN' | 'en-IN') => {
      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor) return;

      const prevRec = recognitionRef.current;
      recognitionRef.current = null;
      prevRec?.abort();

      const rec = new Ctor();
      rec.lang = lang;
      rec.continuous = false;
      rec.interimResults = true;
      rec.maxAlternatives = 3;
      recognitionRef.current = rec;

      p1StartTimeRef.current = performance.now();
      p1SpeechEndTimeRef.current = null;
      setP1ListeningLang(lang);
      setP1Interim('');
      appendP1Log(`start(${lang})`);

      rec.onstart = () => {
        if (recognitionRef.current !== rec) return;
        appendP1Log(`onstart(${lang})`);
      };
      rec.onaudiostart = () => {
        if (recognitionRef.current !== rec) return;
        appendP1Log('onaudiostart');
      };
      rec.onspeechstart = () => {
        if (recognitionRef.current !== rec) return;
        appendP1Log('onspeechstart');
      };
      rec.onspeechend = () => {
        if (recognitionRef.current !== rec) return;
        p1SpeechEndTimeRef.current = performance.now();
        appendP1Log('onspeechend');
      };

      rec.onresult = (event: BrowserSpeechRecognitionEvent) => {
        if (recognitionRef.current !== rec) return;
        const interimParts: string[] = [];
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results.item(i);
          const alt = result.item(0);
          if (!alt) continue;
          if (result.isFinal) {
            const now = performance.now();
            const elapsedFromStartMs = Math.round(now - p1StartTimeRef.current);
            const elapsedFromSpeechEndMs =
              p1SpeechEndTimeRef.current !== null
                ? Math.round(now - p1SpeechEndTimeRef.current)
                : null;
            const confidence =
              typeof alt.confidence === 'number' ? Number(alt.confidence.toFixed(3)) : null;

            setP1Results((prev) => [
              {
                id: `${Date.now()}-${i}`,
                lang,
                transcript: alt.transcript,
                confidence,
                elapsedFromStartMs,
                elapsedFromSpeechEndMs,
              },
              ...prev,
            ]);
            appendP1Log(
              `final[${lang}] conf=${confidence ?? 'n/a'} start=${elapsedFromStartMs}ms`,
            );
          } else {
            interimParts.push(alt.transcript);
          }
        }
        setP1Interim(interimParts.join(' '));
      };

      rec.onerror = (event: BrowserSpeechRecognitionErrorEvent) => {
        if (recognitionRef.current !== rec) return;
        appendP1Log(`onerror: ${event.error} (${event.message || 'no msg'})`);
      };

      rec.onend = () => {
        if (recognitionRef.current !== rec) return;
        recognitionRef.current = null;
        appendP1Log(`onend(${lang})`);
        setP1Interim('');
        setP1ListeningLang(null);
      };

      try {
        rec.start();
      } catch (err) {
        if (recognitionRef.current === rec) {
          recognitionRef.current = null;
          appendP1Log(`start() threw: ${err instanceof Error ? err.message : String(err)}`);
          setP1ListeningLang(null);
        }
      }
    },
    [appendP1Log],
  );

  // Probe 2 handlers
  const indianVoices = useMemo(
    () =>
      voices.filter(
        (v) =>
          v.lang.toLowerCase().startsWith('hi') ||
          v.lang.toLowerCase() === 'en-in' ||
          v.lang.toLowerCase().includes('-in'),
      ),
    [voices],
  );

  const speakS01 = useCallback(
    (variant: 'devanagari' | 'roman') => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      const synth = window.speechSynthesis;

      const text =
        variant === 'devanagari'
          ? STRINGS.spike.p2.devanagariText
          : STRINGS.spike.p2.romanText;
      const utterance = new SpeechSynthesisUtterance(text);
      activeUtteranceRef.current = utterance;
      synth.cancel();

      const rawVoices = synth.getVoices();

      let chosen: SpeechSynthesisVoice | undefined;
      if (selectedVoiceKey !== 'auto') {
        chosen = rawVoices.find((v) => `${v.name}::${v.lang}` === selectedVoiceKey);
      } else if (variant === 'devanagari') {
        chosen =
          rawVoices.find((v) => v.lang.toLowerCase() === 'hi-in') ??
          rawVoices.find((v) => v.lang.toLowerCase().startsWith('hi')) ??
          rawVoices.find((v) => v.lang.toLowerCase() === 'en-in');
      } else {
        chosen =
          rawVoices.find((v) => v.lang.toLowerCase() === 'en-in') ??
          rawVoices.find((v) => v.lang.toLowerCase() === 'hi-in') ??
          rawVoices.find((v) => v.lang.toLowerCase().startsWith('en'));
      }

      if (chosen) {
        try {
          utterance.voice = chosen;
        } catch {
          // Some WebViews reject voice objects; fall back to lang-only
        }
        utterance.lang = chosen.lang;
      } else {
        utterance.lang = variant === 'devanagari' ? 'hi-IN' : 'en-IN';
      }
      utterance.rate = ttsRate;

      const invokeMs = performance.now();
      let startMs = invokeMs;
      let startLatencyMs: number | null = null;
      setTtsSpeaking(true);

      utterance.onstart = () => {
        if (activeUtteranceRef.current !== utterance) return;
        startMs = performance.now();
        startLatencyMs = Math.round(startMs - invokeMs);
      };
      utterance.onend = () => {
        if (activeUtteranceRef.current !== utterance) return;
        activeUtteranceRef.current = null;
        const durationMs = Math.round(performance.now() - startMs);
        setTtsSpeaking(false);
        setTtsRuns((prev) =>
          [
            {
              id: `${Date.now()}`,
              variant,
              voiceName: chosen?.name ?? STRINGS.spike.p2.systemDefaultVoice,
              voiceLang: chosen?.lang ?? utterance.lang,
              rate: ttsRate,
              startLatencyMs,
              durationMs,
              status: 'spoken' as const,
              detail: `${durationMs} ${STRINGS.spike.p2.msUnit}`,
            },
            ...prev,
          ].slice(0, 12),
        );
      };
      utterance.onerror = (event) => {
        if (activeUtteranceRef.current !== utterance) return;
        activeUtteranceRef.current = null;
        setTtsSpeaking(false);
        setTtsRuns((prev) =>
          [
            {
              id: `${Date.now()}`,
              variant,
              voiceName: chosen?.name ?? STRINGS.spike.p2.systemDefaultVoice,
              voiceLang: chosen?.lang ?? utterance.lang,
              rate: ttsRate,
              startLatencyMs,
              durationMs: null,
              status: 'error' as const,
              detail: `error: ${event.error}`,
            },
            ...prev,
          ].slice(0, 12),
        );
      };

      try {
        synth.speak(utterance);
      } catch (err) {
        if (activeUtteranceRef.current === utterance) {
          activeUtteranceRef.current = null;
          setTtsSpeaking(false);
          const msg = err instanceof Error ? err.message : String(err);
          setTtsRuns((prev) =>
            [
              {
                id: `${Date.now()}`,
                variant,
                voiceName: chosen?.name ?? STRINGS.spike.p2.systemDefaultVoice,
                voiceLang: chosen?.lang ?? utterance.lang,
                rate: ttsRate,
                startLatencyMs: null,
                durationMs: null,
                status: 'error' as const,
                detail: `error: ${msg}`,
              },
              ...prev,
            ].slice(0, 12),
          );
        }
      }
    },
    [selectedVoiceKey, ttsRate],
  );

  const stopSpeaking = useCallback(() => {
    activeUtteranceRef.current = null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setTtsSpeaking(false);
  }, []);

  // Probe 3 handlers
  const stopProbe3 = useCallback(() => {
    const rec = p3RecognitionRef.current;
    p3RecognitionRef.current = null;
    try {
      rec?.stop();
    } catch {
      // ignore
    }

    const recorder = p3RecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
      return;
    }

    p3StreamRef.current?.getTracks().forEach((t) => t.stop());
    p3StreamRef.current = null;
    setP3Running(false);
  }, []);

  const startProbe3 = useCallback(async () => {
    if (
      typeof MediaRecorder === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      return;
    }

    // Invalidate any previous session cleanly before starting
    p3SessionIdRef.current += 1;
    const sessionId = p3SessionIdRef.current;

    const prevRec = p3RecognitionRef.current;
    p3RecognitionRef.current = null;
    try {
      prevRec?.abort();
    } catch {
      // ignore
    }
    if (p3RecorderRef.current && p3RecorderRef.current.state !== 'inactive') {
      p3RecorderRef.current.stop();
    }
    p3StreamRef.current?.getTracks().forEach((t) => t.stop());
    p3StreamRef.current = null;

    if (p3AudioUrlRef.current) {
      URL.revokeObjectURL(p3AudioUrlRef.current);
      p3AudioUrlRef.current = null;
    }
    setP3AudioUrl(null);

    p3ChunksRef.current = [];
    setP3Logs([]);
    setP3Stats({
      mimeType: '',
      chunks: 0,
      bytes: 0,
      trackSettings: '',
      recognitionResults: [],
      recognitionErrors: [],
    });
    setP3Running(true);
    setP3Status('running');
    appendP3Log('Requesting getUserMedia(noiseSuppression/echoCancellation/AGC)...');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          noiseSuppression: true,
          echoCancellation: true,
          autoGainControl: true,
        },
      });

      if (p3SessionIdRef.current !== sessionId) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      p3StreamRef.current = stream;

      const audioTrack = stream.getAudioTracks()[0];
      const settings = audioTrack?.getSettings();
      const settingsSummary = settings
        ? JSON.stringify({
            noiseSuppression: settings.noiseSuppression,
            echoCancellation: settings.echoCancellation,
            autoGainControl: settings.autoGainControl,
            sampleRate: settings.sampleRate,
          })
        : 'none';
      setP3Stats((prev) => ({ ...prev, trackSettings: settingsSummary }));
      appendP3Log(`getUserMedia OK: ${settingsSummary}`);

      const mimeType = chooseMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      p3RecorderRef.current = recorder;

      setP3Stats((prev) => ({
        ...prev,
        mimeType: recorder.mimeType || mimeType || 'default',
      }));

      recorder.ondataavailable = (ev) => {
        if (p3SessionIdRef.current !== sessionId) return;
        if (ev.data.size > 0) {
          p3ChunksRef.current.push(ev.data);
          const totalBytes = p3ChunksRef.current.reduce((acc, b) => acc + b.size, 0);
          setP3Stats((prev) => ({
            ...prev,
            chunks: p3ChunksRef.current.length,
            bytes: totalBytes,
          }));
        }
      };

      recorder.onerror = () => {
        if (p3SessionIdRef.current !== sessionId) return;
        appendP3Log('MediaRecorder onerror triggered');
        setP3Status('conflict');
        if (recorder.state !== 'inactive') {
          recorder.stop();
        } else {
          stream.getTracks().forEach((t) => t.stop());
          if (p3StreamRef.current === stream) {
            p3StreamRef.current = null;
          }
          setP3Running(false);
        }
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (p3StreamRef.current === stream) {
          p3StreamRef.current = null;
        }
        if (p3RecorderRef.current === recorder) {
          p3RecorderRef.current = null;
        }
        if (p3SessionIdRef.current !== sessionId) return;

        const blobType = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(p3ChunksRef.current, { type: blobType });
        if (p3AudioUrlRef.current) {
          URL.revokeObjectURL(p3AudioUrlRef.current);
          p3AudioUrlRef.current = null;
        }
        if (blob.size > 0) {
          const url = URL.createObjectURL(blob);
          p3AudioUrlRef.current = url;
          setP3AudioUrl(url);
        } else {
          setP3AudioUrl(null);
        }
        setP3Running(false);
        appendP3Log(`MediaRecorder stopped: ${blob.size} bytes (${blobType})`);
        setP3Status((prev) => (prev === 'conflict' ? 'conflict' : 'done'));
      };

      recorder.start(250);
      appendP3Log(`MediaRecorder started (${recorder.mimeType || 'default'})`);

      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor) {
        appendP3Log('SpeechRecognition missing — MediaRecorder only.');
        return;
      }

      const rec = new Ctor();
      rec.lang = 'hi-IN';
      rec.continuous = false;
      rec.interimResults = true;
      p3RecognitionRef.current = rec;

      rec.onstart = () => {
        if (p3SessionIdRef.current !== sessionId) return;
        appendP3Log('SpeechRecognition started simultaneously');
      };
      rec.onresult = (ev: BrowserSpeechRecognitionEvent) => {
        if (p3SessionIdRef.current !== sessionId) return;
        for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
          const item = ev.results.item(i);
          const alt = item.item(0);
          if (item.isFinal && alt) {
            appendP3Log(`SpeechRecognition final: "${alt.transcript}"`);
            setP3Stats((prev) => ({
              ...prev,
              recognitionResults: [...prev.recognitionResults, alt.transcript],
            }));
          }
        }
      };
      rec.onerror = (ev: BrowserSpeechRecognitionErrorEvent) => {
        if (p3SessionIdRef.current !== sessionId) return;
        const msg = `${ev.error}${ev.message ? `: ${ev.message}` : ''}`;
        appendP3Log(`SpeechRecognition error: ${msg}`);
        setP3Stats((prev) => ({
          ...prev,
          recognitionErrors: [...prev.recognitionErrors, msg],
        }));
        if (CONFLICT_SPEECH_ERRORS.has(ev.error)) {
          setP3Status('conflict');
          if (recorder.state !== 'inactive') {
            appendP3Log('Stopping MediaRecorder after SpeechRecognition conflict...');
            recorder.stop();
          }
        }
      };
      rec.onend = () => {
        if (p3SessionIdRef.current !== sessionId) return;
        appendP3Log('SpeechRecognition ended');
      };

      try {
        rec.start();
      } catch (err) {
        if (p3SessionIdRef.current !== sessionId) return;
        const msg = err instanceof Error ? err.message : String(err);
        appendP3Log(`SpeechRecognition.start threw: ${msg}`);
        setP3Status('conflict');
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      }
    } catch (err) {
      if (p3SessionIdRef.current !== sessionId) return;
      const msg = err instanceof Error ? err.message : String(err);
      appendP3Log(`getUserMedia failed: ${msg}`);
      setP3Status('conflict');
      setP3Running(false);
    }
  }, [appendP3Log]);

  // Probe 4 handlers (Wispr Flow textarea using native beforeinput + input listeners)
  const recordFlowEvent = useCallback(
    (
      eventType: string,
      value: string,
      inputType: string,
      data: string | null,
      isComposing: boolean,
    ) => {
      const now = performance.now();
      const deltaMs =
        lastFlowTimeRef.current === 0 ? 0 : Math.round(now - lastFlowTimeRef.current);
      lastFlowTimeRef.current = now;

      let inputGapMs: number | null = null;
      if (eventType === 'input') {
        inputGapMs =
          lastFlowInputTimeRef.current === 0
            ? 0
            : Math.round(now - lastFlowInputTimeRef.current);
        lastFlowInputTimeRef.current = now;
      }

      const deltaChars =
        eventType === 'beforeinput' ? 0 : value.length - lastFlowLenRef.current;
      if (eventType !== 'beforeinput') {
        lastFlowLenRef.current = value.length;
      }

      setFlowEvents((prev) =>
        [
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            eventType,
            inputType,
            data,
            length: value.length,
            deltaChars,
            deltaMs,
            inputGapMs,
            isComposing,
          },
          ...prev,
        ].slice(0, 30),
      );
    },
    [],
  );

  const scheduleFlowSettle = useCallback((value: string, isComposing = false) => {
    if (flowSettleTimerRef.current) {
      clearTimeout(flowSettleTimerRef.current);
    }
    setFlowSettled(false);
    if (!isComposing && value.trim().length >= 10) {
      flowSettleTimerRef.current = setTimeout(() => {
        setFlowSettled(true);
      }, 900);
    }
  }, []);

  useEffect(() => {
    const textarea = flowTextareaRef.current;
    if (!textarea) return;

    const handleNativeBeforeInput = (ev: Event) => {
      const inputEv = ev as InputEvent;
      recordFlowEvent(
        'beforeinput',
        textarea.value,
        inputEv.inputType || 'unknown',
        inputEv.data ?? null,
        Boolean(inputEv.isComposing),
      );
    };

    const handleNativeInput = (ev: Event) => {
      const inputEv = ev as InputEvent;
      const value = textarea.value;
      const composing = Boolean(inputEv.isComposing);
      setFlowText(value);
      recordFlowEvent(
        'input',
        value,
        inputEv.inputType || 'unknown',
        inputEv.data ?? null,
        composing,
      );
      scheduleFlowSettle(value, composing);
    };

    textarea.addEventListener('beforeinput', handleNativeBeforeInput);
    textarea.addEventListener('input', handleNativeInput);
    return () => {
      textarea.removeEventListener('beforeinput', handleNativeBeforeInput);
      textarea.removeEventListener('input', handleNativeInput);
    };
  }, [recordFlowEvent, scheduleFlowSettle]);

  const handleFlowChange = useCallback((e: ChangeEvent<HTMLTextAreaElement>) => {
    setFlowText(e.currentTarget.value);
  }, []);

  const handleFlowComposition = useCallback(
    (eventType: string, e: CompositionEvent<HTMLTextAreaElement>) => {
      const value = e.currentTarget.value;
      const isComposing = eventType !== 'compositionend';
      recordFlowEvent(eventType, value, 'composition', e.data || null, isComposing);
      if (eventType === 'compositionend') {
        scheduleFlowSettle(value, false);
      }
    },
    [recordFlowEvent, scheduleFlowSettle],
  );

  const clearFlowBox = useCallback(() => {
    if (flowSettleTimerRef.current) {
      clearTimeout(flowSettleTimerRef.current);
    }
    lastFlowLenRef.current = 0;
    lastFlowTimeRef.current = 0;
    lastFlowInputTimeRef.current = 0;
    setFlowText('');
    setFlowEvents([]);
    setFlowSettled(false);
  }, []);

  // Probe 5 handler: install prompt
  const triggerInstallPrompt = useCallback(async () => {
    const outcome = await promptPwaInstall();
    const next = getPwaInstallState();
    setSwState((prev) => ({
      ...prev,
      installPromptAvailable: next.installPromptAvailable,
      installed: prev.installed || outcome === 'accepted' || next.installed,
    }));
  }, []);

  // Probe 6 handlers: vibrate & wakeLock
  const triggerVibrate = useCallback((label: string, pattern: number | number[]) => {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
      setVibrateLog((prev) => [`${nowTimeStamp()} ${label}: unsupported`, ...prev].slice(0, 10));
      return;
    }
    const ok = navigator.vibrate(pattern);
    setVibrateLog((prev) =>
      [`${nowTimeStamp()} ${label} -> returned ${String(ok)}`, ...prev].slice(0, 10),
    );
  }, []);

  const acquireWakeLock = useCallback(async () => {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) {
      setWakeLog((prev) => [`${nowTimeStamp()} wakeLock unsupported`, ...prev].slice(0, 10));
      return;
    }
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      wakeLockRef.current = sentinel;
      setWakeActive(!sentinel.released);
      setWakeLog((prev) => [`${nowTimeStamp()} WakeLock acquired`, ...prev].slice(0, 10));
      sentinel.addEventListener('release', () => {
        setWakeActive(false);
        setWakeLog((prev) => [`${nowTimeStamp()} WakeLock released`, ...prev].slice(0, 10));
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setWakeLog((prev) => [`${nowTimeStamp()} WakeLock error: ${msg}`, ...prev].slice(0, 10));
    }
  }, []);

  const releaseWakeLock = useCallback(async () => {
    if (!wakeLockRef.current) return;
    await wakeLockRef.current.release();
    wakeLockRef.current = null;
    setWakeActive(false);
  }, []);

  // Combined JSON report for DECISIONS.md
  const diagnosticReport = useMemo(
    () =>
      JSON.stringify(
        {
          capturedAt: env.ready ? new Date().toISOString() : 'pending',
          env,
          probe1_speechRecognition: {
            results: p1Results.slice(0, 5),
            recentLogs: p1Logs.slice(0, 8),
          },
          probe2_speechSynthesis: {
            totalVoices: voices.length,
            indianVoices,
            runs: ttsRuns.slice(0, 6),
          },
          probe3_simultaneousMediaRecorderAndSpeech: {
            status: p3Status,
            running: p3Running,
            stats: p3Stats,
            recentLogs: p3Logs.slice(0, 10),
          },
          probe4_wisprFlowTextarea: {
            textLength: flowText.length,
            settledTriggered: flowSettled,
            recentEvents: flowEvents.slice(0, 10),
          },
          probe5_pwaAndSw: swState,
          probe6_vibrateAndWakeLock: {
            vibrateLog: vibrateLog.slice(0, 5),
            wakeActive,
            wakeLog: wakeLog.slice(0, 5),
          },
        },
        null,
        2,
      ),
    [
      env,
      flowEvents,
      flowSettled,
      flowText.length,
      indianVoices,
      p1Logs,
      p1Results,
      p3Logs,
      p3Running,
      p3Stats,
      p3Status,
      swState,
      ttsRuns,
      vibrateLog,
      voices.length,
      wakeActive,
      wakeLog,
    ],
  );

  const copyDiagnosticReport = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(diagnosticReport);
      setCopyBanner(STRINGS.spike.copiedReport);
    } catch {
      setCopyBanner(STRINGS.spike.copyFailed);
    }
  }, [diagnosticReport]);

  const clearAllLogs = useCallback(() => {
    setP1Interim('');
    setP1Results([]);
    setP1Logs([]);
    setTtsRuns([]);
    setP3Logs([]);
    setVibrateLog([]);
    setWakeLog([]);
    setCopyBanner(null);
  }, []);

  return (
    <div className="flex flex-col gap-5 pb-8">
      <header className="flex flex-col gap-2 border-b-2 border-[var(--color-perforation)] pb-3">
        <div className="flex items-center justify-between gap-2">
          <Link
            href="/"
            className="inline-flex min-h-[56px] min-w-[56px] items-center rounded-lg border-2 border-[var(--color-ink-blue)] bg-white px-4 text-base font-bold text-[var(--color-ink-blue)]"
          >
            {STRINGS.spike.backHome}
          </Link>
          <span className="rounded-full bg-[var(--color-paper-yellow)] px-3 py-1 text-sm font-bold text-[var(--color-ink-blue)]">
            {STRINGS.app.name}
          </span>
        </div>
        <h1 className="text-[24px] font-extrabold leading-tight text-[var(--color-ink-blue)]">
          {STRINGS.spike.title}
        </h1>
        <p className="text-base font-medium text-[var(--color-ink-blue)]">
          {STRINGS.spike.subtitle}
        </p>
      </header>

      {/* Environment & Hero Prompt */}
      <section className="rounded-xl border-2 border-[var(--color-ink-blue)] bg-white p-4">
        <h2 className="text-[18px] font-extrabold text-[var(--color-ink-blue)]">
          {STRINGS.spike.envTitle}
        </h2>
        <div className="mt-2 flex flex-wrap gap-2">
          <span
            className={`rounded-full px-3 py-1 text-sm font-bold ${
              env.isSecureContext
                ? 'bg-[var(--color-wa-green)] text-white'
                : 'bg-[var(--color-flag-amber)] text-[var(--color-flag-amber-text)]'
            }`}
          >
            {env.isSecureContext
              ? STRINGS.spike.envSecureYes
              : STRINGS.spike.envSecureNo}
          </span>
          <span className="rounded-full bg-[var(--color-desk-grey)] px-3 py-1 text-sm font-bold text-[var(--color-ink-blue)]">
            {env.online ? STRINGS.spike.envOnlineYes : STRINGS.spike.envOnlineNo}
          </span>
        </div>
        <p className="mt-2 break-words text-sm font-medium text-[var(--color-ink-blue)]">
          {env.userAgent || STRINGS.spike.userAgentPending}
        </p>

        <div className="parchi-card mt-3 p-3">
          <p className="text-sm font-bold text-[var(--color-stamp-red)]">
            {STRINGS.spike.heroPromptLabel}
          </p>
          <p className="font-hand mt-1 text-[18px] leading-snug text-[var(--color-ink-blue)]">
            {STRINGS.spike.heroPromptText}
          </p>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => void copyDiagnosticReport()}
            className="min-h-[56px] w-full rounded-xl bg-[var(--color-ink-blue)] px-4 py-3 text-base font-bold text-white active:opacity-90"
          >
            {STRINGS.spike.copyReport}
          </button>
          <button
            type="button"
            onClick={clearAllLogs}
            className="min-h-[56px] w-full rounded-xl border-2 border-[var(--color-ink-blue)] bg-white px-4 py-3 text-base font-bold text-[var(--color-ink-blue)] active:bg-[var(--color-desk-grey)]"
          >
            {STRINGS.spike.clearLogs}
          </button>
        </div>
        {copyBanner && (
          <p className="mt-2 text-sm font-bold text-[var(--color-wa-green)]">
            {copyBanner}
          </p>
        )}
      </section>

      {/* Probe 1: SpeechRecognition */}
      <section className="rounded-xl border-2 border-[var(--color-ink-blue)] bg-white p-4">
        <h2 className="text-[20px] font-extrabold text-[var(--color-ink-blue)]">
          {STRINGS.spike.p1.title}
        </h2>
        <p className="mt-1 text-base font-medium text-[var(--color-ink-blue)]">
          {STRINGS.spike.p1.desc}
        </p>

        {!env.ready || env.speechRecognition ? (
          <>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={p1ListeningLang !== null}
                onClick={() => startProbe1('hi-IN')}
                className="min-h-[56px] rounded-xl bg-[var(--color-ink-blue)] px-3 py-3 text-base font-bold text-white disabled:opacity-50"
              >
                {STRINGS.spike.p1.startHi}
              </button>
              <button
                type="button"
                disabled={p1ListeningLang !== null}
                onClick={() => startProbe1('en-IN')}
                className="min-h-[56px] rounded-xl bg-[var(--color-wa-green)] px-3 py-3 text-base font-bold text-white disabled:opacity-50"
              >
                {STRINGS.spike.p1.startEn}
              </button>
            </div>
            {p1ListeningLang && (
              <button
                type="button"
                onClick={stopProbe1}
                className="mt-2 min-h-[56px] w-full rounded-xl bg-[var(--color-stamp-red)] px-4 py-3 text-base font-bold text-white"
              >
                {STRINGS.spike.p1.stop} ({p1ListeningLang})
              </button>
            )}
          </>
        ) : (
          <p className="mt-3 rounded-lg bg-[var(--color-flag-amber)] p-3 text-base font-bold text-[var(--color-flag-amber-text)]">
            {STRINGS.spike.p1.unsupported}
          </p>
        )}

        <div className="mt-3 rounded-lg bg-[var(--color-desk-grey)] p-3">
          <p className="text-sm font-bold text-[var(--color-ink-blue)]">
            {STRINGS.spike.p1.interimLabel}
          </p>
          <p className="mt-1 min-h-[24px] text-base font-medium text-[var(--color-ink-blue)]">
            {p1Interim || STRINGS.spike.p1.emptyYet}
          </p>
        </div>

        <div className="mt-3">
          <p className="text-sm font-bold text-[var(--color-ink-blue)]">
            {STRINGS.spike.p1.finalLabel}
          </p>
          {p1Results.length === 0 ? (
            <p className="mt-1 text-sm font-medium text-[var(--color-ink-blue)]">
              {STRINGS.spike.p1.emptyYet}
            </p>
          ) : (
            <ul className="mt-2 flex flex-col gap-2">
              {p1Results.map((r) => (
                <li
                  key={r.id}
                  className="rounded-lg border border-[var(--color-perforation)] bg-[var(--color-paper-yellow)] p-2 text-sm text-[var(--color-ink-blue)]"
                >
                  <p className="font-bold tabular-nums">
                    [{r.lang}] {STRINGS.spike.p1.confLabel}{' '}
                    {r.confidence ?? STRINGS.spike.p1.naLabel} ·{' '}
                    {STRINGS.spike.p1.startLabel} {r.elapsedFromStartMs}{' '}
                    {STRINGS.spike.p1.msUnit}
                    {r.elapsedFromSpeechEndMs !== null
                      ? ` · ${STRINGS.spike.p1.afterEndLabel} ${r.elapsedFromSpeechEndMs} ${STRINGS.spike.p1.msUnit}`
                      : ''}
                  </p>
                  <p className="mt-1 text-base font-medium">{r.transcript}</p>
                </li>
              ))}
            </ul>
          )}
        </div>

        {p1Logs.length > 0 && (
          <pre className="mt-3 max-h-40 overflow-auto rounded-lg bg-[var(--color-desk-grey)] p-2 font-mono text-sm text-[var(--color-ink-blue)]">
            {p1Logs.join('\n')}
          </pre>
        )}
      </section>

      {/* Probe 2: speechSynthesis */}
      <section className="rounded-xl border-2 border-[var(--color-ink-blue)] bg-white p-4">
        <h2 className="text-[20px] font-extrabold text-[var(--color-ink-blue)]">
          {STRINGS.spike.p2.title}
        </h2>
        <p className="mt-1 text-base font-medium text-[var(--color-ink-blue)]">
          {STRINGS.spike.p2.desc}
        </p>

        {!env.ready || env.speechSynthesis ? (
          <>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-bold tabular-nums text-[var(--color-ink-blue)]">
                {STRINGS.spike.p2.allVoicesCount} {voices.length}
              </p>
              <button
                type="button"
                onClick={refreshVoices}
                className="min-h-[56px] rounded-lg border-2 border-[var(--color-ink-blue)] px-4 text-base font-bold text-[var(--color-ink-blue)]"
              >
                {STRINGS.spike.p2.refreshVoices}
              </button>
            </div>

            <div className="mt-2 rounded-lg bg-[var(--color-desk-grey)] p-3">
              <p className="text-sm font-bold text-[var(--color-ink-blue)]">
                {STRINGS.spike.p2.hiVoicesLabel}
              </p>
              {indianVoices.length === 0 ? (
                <p className="mt-1 text-sm font-bold text-[var(--color-flag-amber-text)]">
                  {STRINGS.spike.p2.noHiVoices}
                </p>
              ) : (
                <ul className="mt-1 flex flex-col gap-1 text-sm font-medium text-[var(--color-ink-blue)]">
                  {indianVoices.map((v) => (
                    <li key={`${v.name}-${v.lang}`}>
                      {v.name} ({v.lang}) ·{' '}
                      {v.localService
                        ? STRINGS.spike.p2.voiceLocal
                        : STRINGS.spike.p2.voiceNetwork}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="mt-3 flex flex-col gap-2">
              <label
                htmlFor="spike-voice-select"
                className="text-sm font-bold text-[var(--color-ink-blue)]"
              >
                {STRINGS.spike.p2.voiceSelectLabel}
              </label>
              <select
                id="spike-voice-select"
                value={selectedVoiceKey}
                onChange={(e) => setSelectedVoiceKey(e.target.value)}
                className="min-h-[56px] w-full rounded-lg border-2 border-[var(--color-ink-blue)] bg-white px-3 text-base font-medium text-[var(--color-ink-blue)]"
              >
                <option value="auto">{STRINGS.spike.p2.autoVoice}</option>
                {voices.map((v) => (
                  <option key={`${v.name}::${v.lang}`} value={`${v.name}::${v.lang}`}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </select>

              <label
                htmlFor="spike-rate-select"
                className="text-sm font-bold text-[var(--color-ink-blue)]"
              >
                {STRINGS.spike.p2.rateLabel}
              </label>
              <select
                id="spike-rate-select"
                value={String(ttsRate)}
                onChange={(e) => setTtsRate(Number(e.target.value))}
                className="min-h-[56px] w-full rounded-lg border-2 border-[var(--color-ink-blue)] bg-white px-3 text-base font-medium text-[var(--color-ink-blue)]"
              >
                <option value="1">{STRINGS.spike.p2.rate10}</option>
                <option value="1.05">{STRINGS.spike.p2.rate105}</option>
                <option value="1.1">{STRINGS.spike.p2.rate11}</option>
              </select>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => speakS01('devanagari')}
                className="min-h-[56px] rounded-xl bg-[var(--color-ink-blue)] px-3 py-3 text-base font-bold text-white"
              >
                {STRINGS.spike.p2.speakDevanagari}
              </button>
              <button
                type="button"
                onClick={() => speakS01('roman')}
                className="min-h-[56px] rounded-xl bg-[var(--color-wa-green)] px-3 py-3 text-base font-bold text-white"
              >
                {STRINGS.spike.p2.speakRoman}
              </button>
            </div>

            {ttsSpeaking && (
              <button
                type="button"
                onClick={stopSpeaking}
                className="mt-2 min-h-[56px] w-full rounded-xl bg-[var(--color-stamp-red)] px-4 py-3 text-base font-bold text-white"
              >
                {STRINGS.spike.p2.stopSpeak}
              </button>
            )}

            {ttsRuns.length > 0 && (
              <ul className="mt-3 flex flex-col gap-2">
                {ttsRuns.map((run) => (
                  <li
                    key={run.id}
                    className="rounded-lg bg-[var(--color-paper-yellow)] p-2 text-sm font-medium text-[var(--color-ink-blue)]"
                  >
                    <span className="font-bold tabular-nums">
                      [{run.variant}] {run.voiceName} ({run.voiceLang}) @ {run.rate}x
                      {run.startLatencyMs !== null
                        ? ` · ${STRINGS.spike.p2.startLatencyLabel} ${run.startLatencyMs} ${STRINGS.spike.p2.msUnit}`
                        : ''}{' '}
                      → {run.detail}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <p className="mt-3 rounded-lg bg-[var(--color-flag-amber)] p-3 text-base font-bold text-[var(--color-flag-amber-text)]">
            {STRINGS.spike.p2.unsupported}
          </p>
        )}
      </section>

      {/* Probe 3: Simultaneous MediaRecorder + SpeechRecognition */}
      <section className="rounded-xl border-2 border-[var(--color-ink-blue)] bg-white p-4">
        <h2 className="text-[20px] font-extrabold text-[var(--color-ink-blue)]">
          {STRINGS.spike.p3.title}
        </h2>
        <p className="mt-1 text-base font-medium text-[var(--color-ink-blue)]">
          {STRINGS.spike.p3.desc}
        </p>

        {!env.ready || env.mediaRecorder ? (
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              disabled={p3Running}
              onClick={() => void startProbe3()}
              className="min-h-[56px] rounded-xl bg-[var(--color-ink-blue)] px-4 py-3 text-base font-bold text-white disabled:opacity-50"
            >
              {STRINGS.spike.p3.startBoth}
            </button>
            <button
              type="button"
              disabled={!p3Running}
              onClick={stopProbe3}
              className="min-h-[56px] rounded-xl bg-[var(--color-stamp-red)] px-4 py-3 text-base font-bold text-white disabled:opacity-50"
            >
              {STRINGS.spike.p3.stopBoth}
            </button>
          </div>
        ) : (
          <p className="mt-3 rounded-lg bg-[var(--color-flag-amber)] p-3 text-base font-bold text-[var(--color-flag-amber-text)]">
            {STRINGS.spike.p3.unsupported}
          </p>
        )}

        <p
          className={`mt-3 rounded-lg p-3 text-base font-bold ${
            p3Status === 'conflict'
              ? 'bg-[var(--color-flag-amber)] text-[var(--color-flag-amber-text)]'
              : 'bg-[var(--color-desk-grey)] text-[var(--color-ink-blue)]'
          }`}
        >
          {p3Status === 'idle' && STRINGS.spike.p3.statusIdle}
          {p3Status === 'running' && STRINGS.spike.p3.statusRunning}
          {p3Status === 'done' && STRINGS.spike.p3.statusDone}
          {p3Status === 'conflict' && STRINGS.spike.p3.statusConflict}
        </p>

        <div className="mt-2 text-sm font-medium tabular-nums text-[var(--color-ink-blue)]">
          {STRINGS.spike.p3.mimeLabel} {p3Stats.mimeType || STRINGS.spike.p3.emptyDash} ·{' '}
          {STRINGS.spike.p3.chunksLabel} {p3Stats.chunks} ·{' '}
          {STRINGS.spike.p3.bytesLabel} {p3Stats.bytes}
        </div>

        {p3AudioUrl && (
          <div className="mt-3">
            <p className="text-sm font-bold text-[var(--color-ink-blue)]">
              {STRINGS.spike.p3.audioPreviewLabel}
            </p>
            <audio controls src={p3AudioUrl} className="mt-1 w-full" />
          </div>
        )}

        {p3Logs.length > 0 && (
          <pre className="mt-3 max-h-44 overflow-auto rounded-lg bg-[var(--color-desk-grey)] p-2 font-mono text-sm text-[var(--color-ink-blue)]">
            {p3Logs.join('\n')}
          </pre>
        )}
      </section>

      {/* Probe 4: Wispr Flow <textarea> InputEvent Probe */}
      <section className="rounded-xl border-2 border-[var(--color-ink-blue)] bg-white p-4">
        <h2 className="text-[20px] font-extrabold text-[var(--color-ink-blue)]">
          {STRINGS.spike.p4.title}
        </h2>
        <p className="mt-1 text-base font-medium text-[var(--color-ink-blue)]">
          {STRINGS.spike.p4.desc}
        </p>

        <textarea
          ref={flowTextareaRef}
          value={flowText}
          onChange={handleFlowChange}
          onCompositionStart={(e) => handleFlowComposition('compositionstart', e)}
          onCompositionUpdate={(e) => handleFlowComposition('compositionupdate', e)}
          onCompositionEnd={(e) => handleFlowComposition('compositionend', e)}
          placeholder={STRINGS.spike.p4.placeholder}
          rows={4}
          className="mt-3 w-full rounded-xl border-2 border-[var(--color-ink-blue)] bg-[var(--color-paper-yellow)] p-3 text-base font-medium text-[var(--color-ink-blue)] placeholder:text-[var(--color-flag-amber-text)]"
        />

        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-sm font-bold tabular-nums text-[var(--color-ink-blue)]">
            {STRINGS.spike.p4.charCountLabel} {flowText.length}
          </span>
          <button
            type="button"
            onClick={clearFlowBox}
            className="min-h-[56px] rounded-xl border-2 border-[var(--color-ink-blue)] px-4 text-base font-bold text-[var(--color-ink-blue)]"
          >
            {STRINGS.spike.p4.clearBox}
          </button>
        </div>

        {flowSettled && (
          <p className="mt-2 rounded-lg bg-[var(--color-wa-green)] p-3 text-base font-bold text-white">
            {STRINGS.spike.p4.settledBanner}
          </p>
        )}

        <div className="mt-3 max-h-48 overflow-auto rounded-lg bg-[var(--color-desk-grey)] p-2 font-mono text-sm text-[var(--color-ink-blue)]">
          {flowEvents.length === 0 ? (
            <p>{STRINGS.spike.p4.waitingInput}</p>
          ) : (
            flowEvents.map((ev) => (
              <div key={ev.id} className="border-b border-[var(--color-perforation)] py-1">
                {ev.eventType} | {STRINGS.spike.p4.typeLabel}
                {ev.inputType} | +{ev.deltaChars} {STRINGS.spike.p4.charsUnit} (
                {STRINGS.spike.p4.lenLabel}
                {ev.length}) | +{ev.deltaMs}
                {STRINGS.spike.p4.msUnit}
                {ev.inputGapMs !== null
                  ? ` | ${STRINGS.spike.p4.inputGapLabel}+${ev.inputGapMs}${STRINGS.spike.p4.msUnit}`
                  : ''}{' '}
                | {STRINGS.spike.p4.compLabel}
                {String(ev.isComposing)}
                {ev.data !== null
                  ? ` | ${STRINGS.spike.p4.dataLabel}${JSON.stringify(ev.data)}`
                  : ''}
              </div>
            ))
          )}
        </div>
      </section>

      {/* Probe 5: Service Worker & Install Prompt */}
      <section className="rounded-xl border-2 border-[var(--color-ink-blue)] bg-white p-4">
        <h2 className="text-[20px] font-extrabold text-[var(--color-ink-blue)]">
          {STRINGS.spike.p5.title}
        </h2>
        <p className="mt-1 text-base font-medium text-[var(--color-ink-blue)]">
          {STRINGS.spike.p5.desc}
        </p>

        <div className="mt-3 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => void checkServiceWorkerAndPwa()}
            className="min-h-[56px] w-full rounded-xl bg-[var(--color-ink-blue)] px-4 py-3 text-base font-bold text-white"
          >
            {STRINGS.spike.p5.checkSw}
          </button>

          {swState.installPromptAvailable ? (
            <button
              type="button"
              onClick={() => void triggerInstallPrompt()}
              className="min-h-[56px] w-full rounded-xl bg-[var(--color-wa-green)] px-4 py-3 text-base font-bold text-white"
            >
              {STRINGS.spike.p5.installApp}
            </button>
          ) : (
            <p className="rounded-lg bg-[var(--color-desk-grey)] p-3 text-sm font-bold text-[var(--color-ink-blue)]">
              {swState.installed
                ? STRINGS.spike.p5.installedAlready
                : STRINGS.spike.p5.installNotReady}
            </p>
          )}
        </div>

        <pre className="mt-3 overflow-auto rounded-lg bg-[var(--color-desk-grey)] p-2 font-mono text-sm text-[var(--color-ink-blue)]">
          {JSON.stringify(swState, null, 2)}
        </pre>
      </section>

      {/* Probe 6: navigator.vibrate & Screen Wake Lock */}
      <section className="rounded-xl border-2 border-[var(--color-ink-blue)] bg-white p-4">
        <h2 className="text-[20px] font-extrabold text-[var(--color-ink-blue)]">
          {STRINGS.spike.p6.title}
        </h2>
        <p className="mt-1 text-base font-medium text-[var(--color-ink-blue)]">
          {STRINGS.spike.p6.desc}
        </p>

        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <button
            type="button"
            onClick={() => triggerVibrate('start(20ms)', 20)}
            className="min-h-[56px] rounded-xl bg-[var(--color-ink-blue)] px-3 py-3 text-base font-bold text-white"
          >
            {STRINGS.spike.p6.vibrateStart}
          </button>
          <button
            type="button"
            onClick={() => triggerVibrate('stop(40ms)', 40)}
            className="min-h-[56px] rounded-xl bg-[var(--color-ink-blue)] px-3 py-3 text-base font-bold text-white"
          >
            {STRINGS.spike.p6.vibrateStop}
          </button>
          <button
            type="button"
            onClick={() => triggerVibrate('error(double)', [40, 60, 40])}
            className="min-h-[56px] rounded-xl bg-[var(--color-stamp-red)] px-3 py-3 text-base font-bold text-white"
          >
            {STRINGS.spike.p6.vibrateError}
          </button>
        </div>

        {env.ready && !env.vibrate && (
          <p className="mt-2 text-sm font-bold text-[var(--color-flag-amber-text)]">
            {STRINGS.spike.p6.vibrateUnsupported}
          </p>
        )}

        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void acquireWakeLock()}
            className="min-h-[56px] rounded-xl bg-[var(--color-wa-green)] px-3 py-3 text-base font-bold text-white"
          >
            {STRINGS.spike.p6.wakeAcquire}
          </button>
          <button
            type="button"
            onClick={() => void releaseWakeLock()}
            className="min-h-[56px] rounded-xl border-2 border-[var(--color-ink-blue)] bg-white px-3 py-3 text-base font-bold text-[var(--color-ink-blue)]"
          >
            {STRINGS.spike.p6.wakeRelease}
          </button>
        </div>

        <p className="mt-2 text-sm font-bold text-[var(--color-ink-blue)]">
          {env.ready && !env.wakeLock
            ? STRINGS.spike.p6.wakeUnsupported
            : wakeActive
              ? STRINGS.spike.p6.wakeActive
              : STRINGS.spike.p6.wakeInactive}
        </p>

        {(vibrateLog.length > 0 || wakeLog.length > 0) && (
          <pre className="mt-2 max-h-36 overflow-auto rounded-lg bg-[var(--color-desk-grey)] p-2 font-mono text-sm text-[var(--color-ink-blue)]">
            {[...vibrateLog, ...wakeLog].join('\n')}
          </pre>
        )}
      </section>

      {/* Diagnostic JSON preview */}
      <section className="rounded-xl border-2 border-[var(--color-perforation)] bg-white p-4">
        <h2 className="text-[18px] font-extrabold text-[var(--color-ink-blue)]">
          {STRINGS.spike.reportPreviewTitle}
        </h2>
        <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-[var(--color-desk-grey)] p-2 font-mono text-sm text-[var(--color-ink-blue)]">
          {diagnosticReport}
        </pre>
      </section>
    </div>
  );
}

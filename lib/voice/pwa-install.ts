import type {
  BeforeInstallPromptEvent,
  NavigatorWithStandalone,
} from '@/lib/voice/browser-types';

type InstallListener = () => void;

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installed = false;
let initialized = false;
const listeners = new Set<InstallListener>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function initPwaInstallListener(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const navStandalone = (navigator as NavigatorWithStandalone).standalone === true;
  if (window.matchMedia('(display-mode: standalone)').matches || navStandalone) {
    installed = true;
  }

  window.addEventListener('beforeinstallprompt', (event: Event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notifyListeners();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installed = true;
    notifyListeners();
  });
}

export function getPwaInstallState(): {
  installPromptAvailable: boolean;
  installed: boolean;
} {
  return {
    installPromptAvailable: deferredPrompt !== null,
    installed,
  };
}

export async function promptPwaInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const promptEvent = deferredPrompt;
  if (!promptEvent) return 'unavailable';
  await promptEvent.prompt();
  const choice = await promptEvent.userChoice;
  deferredPrompt = null;
  if (choice.outcome === 'accepted') {
    installed = true;
  }
  notifyListeners();
  return choice.outcome;
}

export function subscribePwaInstall(listener: InstallListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetPwaInstallStateForTests(): void {
  deferredPrompt = null;
  installed = false;
  initialized = false;
  listeners.clear();
}

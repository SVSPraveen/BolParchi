'use client';

import { useEffect } from 'react';
import { initPwaInstallListener } from '@/lib/voice/pwa-install';

export function SwRegister() {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    initPwaInstallListener();
    if (!('serviceWorker' in navigator)) return;
    if (!window.isSecureContext) return;

    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Diagnostic details are inspected explicitly on /spike
    });
  }, []);

  return null;
}

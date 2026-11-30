import type { Metadata, Viewport } from 'next';
import { Kalam, Mukta } from 'next/font/google';
import type { ReactNode } from 'react';
import { SwRegister } from '@/components/SwRegister';
import { STRINGS } from '@/lib/i18n/strings';
import './globals.css';

const mukta = Mukta({
  subsets: ['latin', 'devanagari'],
  weight: ['500', '700', '800'],
  variable: '--font-mukta',
  display: 'swap',
});

const kalam = Kalam({
  subsets: ['latin', 'devanagari'],
  weight: ['400', '700'],
  variable: '--font-kalam',
  display: 'swap',
});

export const metadata: Metadata = {
  title: `${STRINGS.app.name} — ${STRINGS.app.tagline}`,
  description: STRINGS.app.description,
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#14329E',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${mukta.variable} ${kalam.variable}`}>
      <body className="min-h-dvh bg-[var(--color-desk-grey)] text-[var(--color-ink-blue)] antialiased">
        <SwRegister />
        <main className="mx-auto min-h-dvh w-full max-w-[480px] px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-4">
          {children}
        </main>
      </body>
    </html>
  );
}

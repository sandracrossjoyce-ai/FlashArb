import type { Metadata, Viewport } from 'next';
import '@rainbow-me/rainbowkit/styles.css';
import './design-tokens.css';
import './globals.css';
import { Providers } from '@/components/providers';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Flash Arb — Base dashboard',
  description:
    'Live flash-loan arbitrage dashboard for a Base-first executor and TypeScript bot.',
};

export const viewport: Viewport = {
  themeColor: '#0a0a0a',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}

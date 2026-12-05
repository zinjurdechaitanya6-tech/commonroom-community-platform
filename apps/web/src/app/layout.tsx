import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { PwaRegistrar } from '@/components/PwaRegistrar';
import { AuthProvider } from '@/lib/auth-context';
import './globals.css';

export const metadata: Metadata = {
  title: 'Commonroom',
  description: 'Community forum and real-time chat',
  manifest: '/manifest.webmanifest',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AuthProvider>
          <PwaRegistrar />
          {children}
        </AuthProvider>
      </body>
    </html>
  );
}

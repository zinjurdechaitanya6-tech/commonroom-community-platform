'use client';

import { useEffect } from 'react';

export function PwaRegistrar() {
  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      window.location.protocol !== 'file:'
    ) {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // Non-fatal in unsupported or test environments
      });
    }
  }, []);

  return null;
}

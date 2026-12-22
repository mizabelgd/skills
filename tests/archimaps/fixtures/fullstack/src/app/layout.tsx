import type { ReactNode } from 'react';
import { Shell } from '@/ui/shell';

export default function RootLayout({ children }: { children: ReactNode }) {
  return <Shell>{children}</Shell>;
}

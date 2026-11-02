import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export type Tone = 'orange' | 'gray' | 'red' | 'green';

const tones: Record<Tone, string> = {
  orange: 'bg-orange-50 text-orange-700 border-orange-200',
  gray: 'bg-neutral-100 text-neutral-600 border-neutral-200',
  red: 'bg-red-50 text-red-700 border-red-200',
  green: 'bg-brand-50 text-brand-700 border-brand-100',
};

export function Badge({ tone = 'gray', icon, children, className }: { tone?: Tone; icon?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium', tones[tone], className)}>
      {icon}
      {children}
    </span>
  );
}

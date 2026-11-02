import { Loader2 } from 'lucide-react';
import { cn } from '../../lib/cn';

export function Spinner({ className, label = 'Loading' }: { className?: string; label?: string }) {
  return <Loader2 aria-label={label} role="status" className={cn('animate-spin text-neutral-400', className ?? 'size-4')} />;
}

import { useState } from 'react';
import { cn } from '../../lib/cn';
import { initials } from '../../lib/format';

export function Avatar({ name, src, className }: { name: string; src?: string | null; className?: string }) {
  const [broken, setBroken] = useState(false);
  if (src && !broken) {
    return <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} className={cn('size-8 rounded-full object-cover', className)} />;
  }
  return (
    <span aria-hidden className={cn('inline-flex size-8 items-center justify-center rounded-full bg-brand-600 text-xs font-semibold text-white', className)}>
      {initials(name)}
    </span>
  );
}

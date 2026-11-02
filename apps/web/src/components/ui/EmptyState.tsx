import type { ReactNode } from 'react';

export function EmptyState({ icon, title, hint, action }: { icon: ReactNode; title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-20 text-center">
      <div className="mb-1 flex size-12 items-center justify-center rounded-full bg-surface text-neutral-400">{icon}</div>
      <h2 className="text-sm font-semibold text-neutral-800">{title}</h2>
      {hint && <p className="max-w-xs text-xs text-neutral-500">{hint}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

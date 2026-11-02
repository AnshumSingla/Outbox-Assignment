import { X } from 'lucide-react';
import { cn } from '../../lib/cn';

interface Props {
  children: string;
  onRemove?: () => void;
  onClick?: () => void;
  className?: string;
}

export function Chip({ children, onRemove, onClick, className }: Props) {
  const base = 'inline-flex items-center gap-1 rounded-full border border-brand-500/40 bg-brand-50 px-2.5 py-0.5 text-xs text-brand-700';
  if (onClick && !onRemove) {
    return (
      <button type="button" onClick={onClick} className={cn(base, 'font-medium hover:bg-brand-100', className)}>
        {children}
      </button>
    );
  }
  return (
    <span className={cn(base, className)}>
      {children}
      {onRemove && (
        <button type="button" aria-label={`Remove ${children}`} onClick={onRemove} className="rounded-full hover:bg-brand-100">
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

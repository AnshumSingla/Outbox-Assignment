import { useId, type SelectHTMLAttributes } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '../../lib/cn';

interface Props extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  options: Array<{ value: string; label: string }>;
}

export function Select({ label, options, className, id, ...rest }: Props) {
  const auto = useId();
  const selectId = id ?? auto;
  return (
    <div>
      {label && (
        <label htmlFor={selectId} className="mb-1 block text-xs font-medium text-neutral-600">
          {label}
        </label>
      )}
      <div className="relative">
        <select id={selectId} className={cn('h-9 w-full appearance-none rounded-lg bg-surface pl-3 pr-8 text-[13px]', className)} {...rest}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-neutral-400" />
      </div>
    </div>
  );
}

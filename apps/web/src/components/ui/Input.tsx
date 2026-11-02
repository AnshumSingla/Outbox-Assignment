import { forwardRef, useId, type InputHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

interface Props extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  /** "filled" is the grey field used on the login card, "bare" is the borderless inline field used in compose. */
  variant?: 'filled' | 'bare';
}

export const Input = forwardRef<HTMLInputElement, Props>(function Input({ label, error, variant = 'filled', className, id, ...rest }, ref) {
  const auto = useId();
  const inputId = id ?? auto;
  return (
    <div className="w-full">
      {label && (
        <label htmlFor={inputId} className="mb-1 block text-xs font-medium text-neutral-600">
          {label}
        </label>
      )}
      <input
        ref={ref}
        id={inputId}
        aria-invalid={!!error}
        aria-describedby={error ? `${inputId}-error` : undefined}
        className={cn(
          'w-full text-[13px] placeholder:text-neutral-400',
          variant === 'filled' ? 'h-10 rounded-lg bg-surface px-3' : 'h-8 bg-transparent px-1',
          error && 'ring-1 ring-red-400',
          className,
        )}
        {...rest}
      />
      {error && (
        <p id={`${inputId}-error`} className="mt-1 text-xs text-red-600">
          {error}
        </p>
      )}
    </div>
  );
});

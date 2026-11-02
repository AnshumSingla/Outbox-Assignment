import { Filter } from 'lucide-react';
import { useSenders } from '../../api/hooks';
import { Button } from '../../components/ui/Button';
import { IconButton } from '../../components/ui/IconButton';
import { Popover } from '../../components/ui/Popover';
import { Select } from '../../components/ui/Select';

export interface ListFilters {
  status: string;
  senderId: string;
  from: string;
  to: string;
  starred: boolean;
  archived: boolean;
}

export const EMPTY_FILTERS: ListFilters = { status: '', senderId: '', from: '', to: '', starred: false, archived: false };

export const activeFilterCount = (f: ListFilters) => Object.entries(f).filter(([, v]) => v !== '' && v !== false).length;

interface Props {
  tab: 'scheduled' | 'sent';
  value: ListFilters;
  onChange: (next: ListFilters) => void;
}

export function FilterPopover({ tab, value, onChange }: Props) {
  const senders = useSenders();
  const count = activeFilterCount(value);
  const set = <K extends keyof ListFilters>(key: K, v: ListFilters[K]) => onChange({ ...value, [key]: v });

  return (
    <Popover
      className="w-72 p-4"
      trigger={({ toggle, open }) => (
        <div className="relative">
          <IconButton label="Filter" onClick={toggle} active={open || count > 0} aria-expanded={open}>
            <Filter className="size-4" />
          </IconButton>
          {count > 0 && <span className="pointer-events-none absolute -right-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full bg-brand-600 text-[9px] font-semibold text-white">{count}</span>}
        </div>
      )}
    >
      {(close) => (
        <div className="space-y-3">
          {tab === 'sent' && (
            <Select
              label="Status"
              value={value.status}
              onChange={(e) => set('status', e.target.value)}
              options={[
                { value: '', label: 'Sent and failed' },
                { value: 'SENT', label: 'Sent' },
                { value: 'FAILED', label: 'Failed' },
              ]}
            />
          )}
          <Select
            label="Sender"
            value={value.senderId}
            onChange={(e) => set('senderId', e.target.value)}
            options={[{ value: '', label: 'All senders' }, ...(senders.data ?? []).map((s) => ({ value: s.id, label: s.email }))]}
          />
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs font-medium text-neutral-600">
              From
              <input type="date" value={value.from} onChange={(e) => set('from', e.target.value)} className="mt-1 h-9 w-full rounded-lg bg-surface px-2 text-[13px]" />
            </label>
            <label className="text-xs font-medium text-neutral-600">
              To
              <input type="date" value={value.to} min={value.from || undefined} onChange={(e) => set('to', e.target.value)} className="mt-1 h-9 w-full rounded-lg bg-surface px-2 text-[13px]" />
            </label>
          </div>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={value.starred} onChange={(e) => set('starred', e.target.checked)} className="size-4 accent-brand-600" />
            Starred only
          </label>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={value.archived} onChange={(e) => set('archived', e.target.checked)} className="size-4 accent-brand-600" />
            Show archived instead
          </label>
          <div className="flex justify-between pt-1">
            <Button variant="ghost" size="sm" onClick={() => onChange(EMPTY_FILTERS)} disabled={count === 0}>
              Reset
            </Button>
            <Button size="sm" onClick={close}>
              Done
            </Button>
          </div>
        </div>
      )}
    </Popover>
  );
}

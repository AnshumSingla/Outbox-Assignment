import { useState } from 'react';
import { Clock } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { IconButton } from '../../components/ui/IconButton';
import { Popover } from '../../components/ui/Popover';
import { formatFull, toLocalInput, tomorrowAt } from '../../lib/format';

const PRESETS = [
  { label: 'Tomorrow', at: () => tomorrowAt(9) },
  { label: 'Tomorrow, 10:00 AM', at: () => tomorrowAt(10) },
  { label: 'Tomorrow, 11:00 AM', at: () => tomorrowAt(11) },
  { label: 'Tomorrow, 3:00 PM', at: () => tomorrowAt(15) },
];

interface Props {
  value: Date | null;
  onChange: (value: Date | null) => void;
}

function Panel({ value, onChange, close }: Props & { close: () => void }) {
  const [draft, setDraft] = useState(value ? toLocalInput(value) : '');
  const [error, setError] = useState('');

  const apply = () => {
    if (!draft) return setError('Pick a date and time');
    const at = new Date(draft);
    if (Number.isNaN(at.getTime())) return setError('That date is not valid');
    if (at.getTime() < Date.now() - 60_000) return setError('Pick a time in the future');
    onChange(at);
    close();
  };

  return (
    <div className="w-64 p-4">
      <h3 className="mb-3 text-[13px] font-semibold">Send Later</h3>
      <input
        type="datetime-local"
        value={draft}
        min={toLocalInput(new Date())}
        onChange={(e) => {
          setDraft(e.target.value);
          setError('');
        }}
        aria-label="Pick date and time"
        className="h-9 w-full rounded-lg border border-line px-2 text-[13px]"
      />
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      <ul className="mt-3 space-y-0.5">
        {PRESETS.map((p) => (
          <li key={p.label}>
            <button type="button" onClick={() => { setDraft(toLocalInput(p.at())); setError(''); }} className="w-full rounded-md px-2 py-1.5 text-left text-xs text-neutral-700 hover:bg-neutral-100">
              {p.label}
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex items-center justify-between">
        {value ? (
          <button type="button" onClick={() => { onChange(null); close(); }} className="text-xs text-neutral-500 hover:underline">
            Send immediately
          </button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={close}>
            Cancel
          </Button>
          <Button variant="outline" size="sm" pill onClick={apply}>
            Done
          </Button>
        </div>
      </div>
    </div>
  );
}

export function SendLaterPopover({ value, onChange }: Props) {
  return (
    <Popover
      trigger={({ toggle, open }) => (
        <IconButton label={value ? `Scheduled for ${formatFull(value.toISOString())}` : 'Send later'} onClick={toggle} active={open || !!value} aria-expanded={open}>
          <Clock className="size-[18px]" />
        </IconButton>
      )}
    >
      {(close) => <Panel value={value} onChange={onChange} close={close} />}
    </Popover>
  );
}

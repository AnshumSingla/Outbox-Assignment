import { useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import toast from 'react-hot-toast';
import { Upload } from 'lucide-react';
import { EMAIL_REGEX, extractEmails } from '@reachinbox/shared';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { Modal } from '../../components/ui/Modal';

interface Props {
  recipients: string[];
  onChange: (next: string[]) => void;
  max: number;
  error?: string;
}

const VISIBLE_CHIPS = 3;

export function RecipientsField({ recipients, onChange, max, error }: Props) {
  const [draft, setDraft] = useState('');
  const [listOpen, setListOpen] = useState(false);
  const [source, setSource] = useState<{ name: string; found: number } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const add = (candidates: string[]) => {
    const merged = [...new Set([...recipients, ...candidates])];
    if (merged.length > max) {
      toast.error(`You can schedule up to ${max} recipients at a time.`);
      onChange(merged.slice(0, max));
      return;
    }
    onChange(merged);
  };

  /**
   * Turns every complete token in `text` into a chip and returns what should stay in the input.
   * `flush` treats the last token as complete too (Enter, Tab, blur). An invalid single token is
   * kept in the input so it can be corrected instead of silently disappearing.
   */
  const commit = (text: string, flush: boolean): string => {
    const tokens = text.split(/[\s,;]+/).filter(Boolean);
    const endsWithSeparator = /[\s,;]$/.test(text);
    const pending = flush || endsWithSeparator ? '' : (tokens.pop() ?? '');

    const valid: string[] = [];
    const invalid: string[] = [];
    for (const token of tokens) (EMAIL_REGEX.test(token.toLowerCase()) ? valid : invalid).push(token.toLowerCase());

    if (valid.length) add(valid);
    if (invalid.length) {
      toast.error(`${invalid[0]} is not a valid email address${invalid.length > 1 ? ` (and ${invalid.length - 1} more)` : ''}.`, { id: 'bad-email' });
      if (flush && valid.length === 0 && invalid.length === 1) return invalid[0]!;
    }
    return pending;
  };

  const onDraftChange = (value: string) => setDraft(/[\s,;]/.test(value) ? commit(value, false) : value);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if ((e.key === 'Enter' || e.key === 'Tab') && draft.trim()) {
      e.preventDefault();
      setDraft(commit(draft, true));
    } else if (e.key === 'Backspace' && !draft && recipients.length) {
      onChange(recipients.slice(0, -1));
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const found = extractEmails(e.clipboardData.getData('text'));
    if (found.length > 1) {
      e.preventDefault();
      add(found);
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return void toast.error('That file is larger than 5 MB.');
    const found = extractEmails(await file.text());
    if (found.length === 0) {
      toast.error('No email addresses found in that file. Use a CSV or text file with one address per row.');
      return;
    }
    setSource({ name: file.name, found: found.length });
    add(found);
    toast.success(`Found ${found.length} email address${found.length === 1 ? '' : 'es'} in ${file.name}`);
  };

  const remove = (email: string) => onChange(recipients.filter((r) => r !== email));
  const shown = recipients.length > VISIBLE_CHIPS + 1 ? recipients.slice(0, VISIBLE_CHIPS) : recipients;
  const hidden = recipients.length - shown.length;

  return (
    <div>
      <div className="flex items-center gap-3 border-b border-line py-1.5">
        <label htmlFor="to" className="w-12 shrink-0 text-xs text-neutral-500">
          To
        </label>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {shown.map((r) => (
            <Chip key={r} onRemove={() => remove(r)}>
              {r}
            </Chip>
          ))}
          {hidden > 0 && <Chip onClick={() => setListOpen(true)}>{`+${hidden}`}</Chip>}
          <input
            id="to"
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => draft.trim() && setDraft(commit(draft, true))}
            placeholder={recipients.length ? '' : 'recipient@example.com'}
            aria-invalid={!!error}
            className="h-8 min-w-40 flex-1 bg-transparent px-1 text-[13px] placeholder:text-neutral-400"
          />
        </div>
        <input ref={fileInput} type="file" accept=".csv,.txt,text/csv,text/plain" hidden onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
        <button type="button" onClick={() => fileInput.current?.click()} className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-brand-700 hover:underline">
          <Upload className="size-3.5" /> Upload List
        </button>
      </div>
      <div className="flex min-h-5 items-center justify-between pl-[60px] pt-1 text-xs">
        {error ? <span className="text-red-600">{error}</span> : <span />}
        {recipients.length > 0 && (
          <span className="text-neutral-500">
            {recipients.length} recipient{recipients.length === 1 ? '' : 's'}
            {source && ` · ${source.found} detected in ${source.name}`}
          </span>
        )}
      </div>

      <Modal
        open={listOpen}
        title={`${recipients.length} recipients`}
        onClose={() => setListOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => onChange([])}>
              Remove all
            </Button>
            <Button onClick={() => setListOpen(false)}>Done</Button>
          </>
        }
      >
        <div className="flex flex-wrap gap-1.5">
          {recipients.map((r) => (
            <Chip key={r} onRemove={() => remove(r)}>
              {r}
            </Chip>
          ))}
        </div>
      </Modal>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ArrowLeft, File as FileIcon, Info, Paperclip, X } from 'lucide-react';
import { createCampaignSchema, planSlots } from '@reachinbox/shared';
import { ApiError } from '../../api/client';
import { useConfig, useCreateCampaign, useSenders } from '../../api/hooks';
import { RichTextEditor } from '../../components/editor/RichTextEditor';
import { Avatar } from '../../components/ui/Avatar';
import { Button } from '../../components/ui/Button';
import { IconButton } from '../../components/ui/IconButton';
import { Modal } from '../../components/ui/Modal';
import { Spinner } from '../../components/ui/Spinner';
import { cn } from '../../lib/cn';
import { formatBytes, formatFull } from '../../lib/format';
import { useUser } from '../auth/RequireAuth';
import { UserMenu } from '../layout/UserMenu';
import { RecipientsField } from './RecipientsField';
import { SendLaterPopover } from './SendLaterPopover';

const MAX_RECIPIENTS = 5000;

function FileCard({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file.type.startsWith('image/')) return;
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  return (
    <div className="relative w-36 overflow-hidden rounded-lg border border-line bg-white">
      <div className="flex h-20 items-center justify-center bg-surface">{url ? <img src={url} alt="" className="size-full object-cover" /> : <FileIcon className="size-7 text-neutral-400" />}</div>
      <div className="px-2 py-1.5">
        <p className="truncate text-xs font-medium">{file.name}</p>
        <p className="text-[11px] text-neutral-500">{formatBytes(file.size)}</p>
      </div>
      <button type="button" aria-label={`Remove ${file.name}`} onClick={onRemove} className="absolute right-1 top-1 rounded-full bg-white/90 p-0.5 shadow hover:bg-white">
        <X className="size-3.5" />
      </button>
    </div>
  );
}

function FieldRow({ label, htmlFor, children, error }: { label: string; htmlFor: string; children: React.ReactNode; error?: string }) {
  return (
    <div>
      <div className="flex items-center gap-3 border-b border-line py-1.5">
        <label htmlFor={htmlFor} className="w-12 shrink-0 text-xs text-neutral-500">
          {label}
        </label>
        {children}
      </div>
      {error && <p className="pl-[60px] pt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}

export function ComposePage() {
  const navigate = useNavigate();
  const user = useUser();
  const senders = useSenders();
  const config = useConfig();
  const create = useCreateCampaign();
  const fileInput = useRef<HTMLInputElement>(null);

  const [senderId, setSenderId] = useState('');
  const [recipients, setRecipients] = useState<string[]>([]);
  const [subject, setSubject] = useState('');
  const [delay, setDelay] = useState('');
  const [hourly, setHourly] = useState('');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [startAt, setStartAt] = useState<Date | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [discardOpen, setDiscardOpen] = useState(false);

  const minDelay = config.data?.minSendIntervalSeconds ?? 2;
  const maxHourly = config.data?.maxEmailsPerHourPerSender ?? 50;
  const effectiveSender = senderId || senders.data?.[0]?.id || '';
  const dirty = recipients.length > 0 || subject !== '' || body !== '' || files.length > 0;

  // Warn on tab close / refresh while there is unsent work.
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  const effective = useMemo(
    () => ({
      delaySeconds: Math.max(Number(delay === '' ? minDelay : delay) || 0, minDelay),
      hourlyLimit: Math.min(Math.max(Math.floor(Number(hourly === '' ? maxHourly : hourly)) || 1, 1), maxHourly),
    }),
    [delay, hourly, minDelay, maxHourly],
  );

  // The same pure planner the server uses, so what you see here is what gets persisted.
  const preview = useMemo(() => {
    if (recipients.length === 0) return null;
    const slots = planSlots({ count: recipients.length, startAt: startAt ?? new Date(), delayMs: effective.delaySeconds * 1000, hourlyLimit: effective.hourlyLimit });
    return { first: slots[0]!, last: slots[slots.length - 1]! };
  }, [recipients.length, startAt, effective]);

  const addFiles = (picked: FileList | null) => {
    if (!picked) return;
    const maxCount = config.data?.maxAttachments ?? 5;
    const maxBytes = (config.data?.maxAttachmentMb ?? 5) * 1024 * 1024;
    const next = [...files];
    for (const f of Array.from(picked)) {
      if (f.size > maxBytes) toast.error(`${f.name} is larger than ${config.data?.maxAttachmentMb ?? 5} MB.`);
      else if (next.length >= maxCount) toast.error(`You can attach up to ${maxCount} files.`);
      else next.push(f);
    }
    setFiles(next);
  };

  const submit = () => {
    const payload = {
      senderId: effectiveSender,
      subject,
      bodyHtml: body,
      recipients,
      ...(startAt ? { startAt: startAt.toISOString() } : {}),
      delaySeconds: effective.delaySeconds,
      hourlyLimit: effective.hourlyLimit,
    };
    const parsed = createCampaignSchema.safeParse(payload);
    if (!parsed.success) {
      const found: Record<string, string> = {};
      for (const issue of parsed.error.issues) found[String(issue.path[0])] ??= issue.message;
      setErrors(found);
      toast.error(Object.values(found)[0] ?? 'Check the highlighted fields');
      return;
    }
    if (startAt && startAt.getTime() < Date.now() - 60_000) {
      toast.error('The chosen send time has passed. Pick a new time.');
      return;
    }
    setErrors({});
    create.mutate(
      { payload: parsed.data, files },
      {
        onSuccess: (res) => {
          toast.success(`Scheduled ${res.count} email${res.count === 1 ? '' : 's'}. The first goes out ${formatFull(res.firstAt)}.`, { duration: 6000 });
          navigate('/scheduled', { replace: true });
        },
        onError: (err) => {
          if (err instanceof ApiError && err.fields) setErrors(err.fields);
          toast.error(err.message);
        },
      },
    );
  };

  const leave = () => (dirty ? setDiscardOpen(true) : navigate(-1));

  return (
    <div className="mx-auto max-w-4xl px-4 py-4 md:px-6">
      <header className="mb-6 flex items-center gap-3">
        <IconButton label="Back" onClick={leave}>
          <ArrowLeft className="size-5" />
        </IconButton>
        <h1 className="flex-1 text-lg font-semibold text-neutral-900">Compose New Email</h1>
        <div className="relative">
          <IconButton label="Attach files" onClick={() => fileInput.current?.click()}>
            <Paperclip className="size-[18px]" />
          </IconButton>
          {files.length > 0 && <span className="pointer-events-none absolute -right-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full bg-brand-600 text-[9px] font-semibold text-white">{files.length}</span>}
        </div>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
        <SendLaterPopover value={startAt} onChange={setStartAt} />
        <Button variant="outline" pill size="sm" loading={create.isPending} onClick={submit}>
          {startAt ? 'Send Later' : 'Send'}
        </Button>
        <UserMenu trigger={({ toggle }) => (
          <button type="button" onClick={toggle} aria-label="Account menu" className="rounded-full">
            <Avatar name={user.name} src={user.avatarUrl} />
          </button>
        )} />
      </header>

      <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="mx-auto max-w-3xl space-y-1" noValidate>
        <FieldRow label="From" htmlFor="from" error={errors.senderId}>
          {senders.isPending ? (
            <Spinner />
          ) : (
            <select id="from" value={effectiveSender} onChange={(e) => setSenderId(e.target.value)} className="h-8 rounded-md bg-surface px-2 text-[13px]">
              {senders.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.email}
                </option>
              ))}
            </select>
          )}
        </FieldRow>

        <RecipientsField recipients={recipients} onChange={setRecipients} max={MAX_RECIPIENTS} {...(errors.recipients ? { error: errors.recipients } : {})} />

        <FieldRow label="Subject" htmlFor="subject" error={errors.subject}>
          <input id="subject" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" maxLength={200} className="h-8 flex-1 bg-transparent px-1 text-[13px] placeholder:text-neutral-400" />
        </FieldRow>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 py-3 text-xs text-neutral-600">
          <label className="flex items-center gap-2">
            Delay between 2 emails
            <input
              type="number"
              min={minDelay}
              step="any"
              inputMode="decimal"
              value={delay}
              onChange={(e) => setDelay(e.target.value)}
              placeholder={String(minDelay).padStart(2, '0')}
              aria-label="Delay between two emails in seconds"
              className="h-8 w-16 rounded-md bg-surface px-2 text-center text-[13px]"
            />
            <span className="text-neutral-400">sec</span>
          </label>
          <label className="flex items-center gap-2">
            Hourly Limit
            <input
              type="number"
              min={1}
              max={maxHourly}
              inputMode="numeric"
              value={hourly}
              onChange={(e) => setHourly(e.target.value)}
              placeholder={String(maxHourly)}
              aria-label="Maximum emails per hour"
              className={cn('h-8 w-16 rounded-md bg-surface px-2 text-center text-[13px]', errors.hourlyLimit && 'ring-1 ring-red-400')}
            />
            <span className="text-neutral-400">/ hour</span>
          </label>
          <span className="flex items-center gap-1 text-[11px] text-neutral-400">
            <Info className="size-3" /> Minimum {minDelay}s between sends, up to {maxHourly} per hour per sender.
          </span>
        </div>

        <RichTextEditor onChange={setBody} {...(errors.bodyHtml ? { error: errors.bodyHtml } : {})} />

        {files.length > 0 && (
          <div className="flex flex-wrap gap-3 pt-3">
            {files.map((f, i) => (
              <FileCard key={`${f.name}-${i}`} file={f} onRemove={() => setFiles(files.filter((_, idx) => idx !== i))} />
            ))}
          </div>
        )}

        {preview && (
          <p className="pt-3 text-xs text-neutral-500" aria-live="polite">
            {recipients.length} email{recipients.length === 1 ? '' : 's'} · first {formatFull(preview.first.toISOString())}
            {recipients.length > 1 && <> · last {formatFull(preview.last.toISOString())}</>} · at most {effective.hourlyLimit} per hour
          </p>
        )}
      </form>

      <Modal
        open={discardOpen}
        title="Discard this draft?"
        onClose={() => setDiscardOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDiscardOpen(false)}>
              Keep editing
            </Button>
            <Button variant="danger" onClick={() => navigate(-1)}>
              Discard
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-neutral-600">Your recipients, message and attachments have not been scheduled and will be lost.</p>
      </Modal>
    </div>
  );
}

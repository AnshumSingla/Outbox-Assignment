import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AlertCircle, Archive, ArchiveRestore, ArrowLeft, ChevronDown, Clock, ExternalLink, File as FileIcon, Star, Trash2 } from 'lucide-react';
import type { AttachmentDto, EmailDetail } from '@reachinbox/shared';
import { ApiError } from '../../api/client';
import { useDeleteEmail, useEmail, usePatchEmail } from '../../api/hooks';
import { Avatar } from '../../components/ui/Avatar';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { IconButton } from '../../components/ui/IconButton';
import { Modal } from '../../components/ui/Modal';
import { Spinner } from '../../components/ui/Spinner';
import { cn } from '../../lib/cn';
import { formatBytes, formatFull } from '../../lib/format';
import { useUser } from '../auth/RequireAuth';
import { UserMenu } from '../layout/UserMenu';

function AttachmentCard({ file }: { file: AttachmentDto }) {
  const isImage = file.mimeType.startsWith('image/');
  return (
    <a href={file.url} download={file.filename} className="w-44 overflow-hidden rounded-lg border border-line hover:border-neutral-300">
      <div className="flex h-24 items-center justify-center bg-surface">
        {isImage ? <img src={file.url} alt="" className="size-full object-cover" /> : <FileIcon className="size-8 text-neutral-400" />}
      </div>
      <div className="px-2.5 py-2">
        <p className="truncate text-xs font-medium">{file.filename}</p>
        <p className="text-[11px] text-neutral-500">{formatBytes(file.size)}</p>
      </div>
    </a>
  );
}

function HeaderRows({ email }: { email: EmailDetail }) {
  const rows: Array<[string, string | null]> = [
    ['From', `${email.senderName} <${email.senderEmail}>`],
    ['To', email.toEmail],
    ['Scheduled', formatFull(email.scheduledAt)],
    ['Sent', email.sentAt ? formatFull(email.sentAt) : null],
    ['Message-ID', email.messageId],
    ['Attempts', String(email.attempts)],
    ['Delayed by rate limit', email.deferrals ? `${email.deferrals} time(s)` : null],
  ];
  return (
    <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-lg bg-surface p-3 text-xs">
      {rows.map(([k, v]) =>
        v ? (
          <div key={k} className="contents">
            <dt className="text-neutral-500">{k}</dt>
            <dd className="break-all text-neutral-800">{v}</dd>
          </div>
        ) : null,
      )}
      {email.previewUrl && (
        <div className="contents">
          <dt className="text-neutral-500">Ethereal</dt>
          <dd>
            <a href={email.previewUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand-700 hover:underline">
              View delivered message <ExternalLink className="size-3" />
            </a>
          </dd>
        </div>
      )}
    </dl>
  );
}

export function EmailDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const user = useUser();
  const query = useEmail(id);
  const patch = usePatchEmail();
  const remove = useDeleteEmail();
  const [showHeaders, setShowHeaders] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const email = query.data;
  const isScheduled = email?.status === 'SCHEDULED';
  const fallback = isScheduled || email?.status === 'SENDING' ? '/scheduled' : '/sent';
  const goBack = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate(fallback));

  if (query.isPending) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-6" />
      </div>
    );
  }
  if (query.isError || !email) {
    const notFound = query.error instanceof ApiError && query.error.status === 404;
    return (
      <EmptyState
        icon={<AlertCircle className="size-5" />}
        title={notFound ? 'This email does not exist' : 'Could not load this email'}
        hint={notFound ? 'It may have been removed.' : query.error?.message}
        action={<Button variant="outline" onClick={() => navigate('/scheduled')}>Back to Scheduled</Button>}
      />
    );
  }

  const onArchive = () =>
    patch.mutate(
      { id: email.id, patch: { archived: !email.archived } },
      {
        onSuccess: () => {
          toast.success(email.archived ? 'Moved back to the list' : 'Archived');
          if (!email.archived) goBack();
        },
        onError: (e) => toast.error(e.message),
      },
    );

  const onDelete = () =>
    remove.mutate(email.id, {
      onSuccess: () => {
        toast.success(isScheduled ? 'Scheduled email cancelled' : 'Moved to trash');
        setConfirmOpen(false);
        navigate(fallback, { replace: true });
      },
      onError: (e) => {
        toast.error(e.message);
        setConfirmOpen(false);
      },
    });

  return (
    <div className="mx-auto flex h-full max-w-5xl flex-col px-4 py-4 md:px-6">
      <header className="mb-5 flex items-center gap-3">
        <IconButton label="Back" onClick={goBack}>
          <ArrowLeft className="size-5" />
        </IconButton>
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold text-neutral-900">{email.subject}</h1>
        <IconButton label={email.starred ? 'Remove star' : 'Star'} onClick={() => patch.mutate({ id: email.id, patch: { starred: !email.starred } })} active={email.starred}>
          <Star className={cn('size-[18px]', email.starred && 'fill-amber-400 text-amber-400')} />
        </IconButton>
        <IconButton label={email.archived ? 'Unarchive' : 'Archive'} onClick={onArchive} disabled={patch.isPending}>
          {email.archived ? <ArchiveRestore className="size-[18px]" /> : <Archive className="size-[18px]" />}
        </IconButton>
        <IconButton label={isScheduled ? 'Cancel scheduled email' : 'Move to trash'} onClick={() => setConfirmOpen(true)} disabled={email.status === 'SENDING'}>
          <Trash2 className="size-[18px]" />
        </IconButton>
        <span className="h-5 w-px bg-line" />
        <UserMenu trigger={({ toggle }) => (
          <button type="button" onClick={toggle} aria-label="Account menu" className="rounded-full">
            <Avatar name={user.name} src={user.avatarUrl} />
          </button>
        )} />
      </header>

      {isScheduled && (
        <p className="mb-4 flex items-center gap-2 rounded-lg border border-orange-200 bg-orange-50 px-3 py-2 text-xs text-orange-800">
          <Clock className="size-4" /> Scheduled for {formatFull(email.scheduledAt)}.
          {email.deferrals > 0 && ' It was moved here because the sender reached its hourly limit.'}
        </p>
      )}
      {email.status === 'FAILED' && (
        <p className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          <AlertCircle className="mt-0.5 size-4 shrink-0" /> This email could not be delivered{email.lastError ? `: ${email.lastError}` : '.'}
        </p>
      )}

      <article className="max-w-3xl">
        <div className="mb-4 flex items-start gap-3">
          <Avatar name={email.senderName} className="size-9" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px]">
              <span className="font-semibold">{email.senderName}</span> <span className="text-neutral-500">&lt;{email.senderEmail}&gt;</span>
            </p>
            <button type="button" onClick={() => setShowHeaders((s) => !s)} aria-expanded={showHeaders} className="inline-flex items-center gap-0.5 text-xs text-neutral-500 hover:text-neutral-800">
              to {email.toEmail} <ChevronDown className={cn('size-3.5 transition-transform', showHeaders && 'rotate-180')} />
            </button>
          </div>
          <time className="shrink-0 text-xs text-neutral-500">{formatFull(email.sentAt ?? email.scheduledAt)}</time>
        </div>

        {showHeaders && <HeaderRows email={email} />}

        <div className="rich text-[14px] leading-relaxed text-neutral-800" dangerouslySetInnerHTML={{ __html: email.bodyHtml }} />

        {email.attachments.length > 0 && (
          <div className="mt-6 flex flex-wrap gap-3">
            {email.attachments.map((f) => (
              <AttachmentCard key={f.id} file={f} />
            ))}
          </div>
        )}
      </article>

      <Modal
        open={confirmOpen}
        title={isScheduled ? 'Cancel this scheduled email?' : 'Move this email to trash?'}
        onClose={() => setConfirmOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmOpen(false)}>
              Keep it
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={onDelete}>
              {isScheduled ? 'Cancel email' : 'Move to trash'}
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-neutral-600">
          {isScheduled ? `It will not be sent to ${email.toEmail}. This cannot be undone.` : 'It will disappear from your lists.'}
        </p>
      </Modal>
    </div>
  );
}

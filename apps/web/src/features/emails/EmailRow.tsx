import { Link } from 'react-router-dom';
import { AlertCircle, Clock, Loader2, Star } from 'lucide-react';
import type { EmailListItem } from '@reachinbox/shared';
import { usePatchEmail } from '../../api/hooks';
import { Badge } from '../../components/ui/Badge';
import { cn } from '../../lib/cn';
import { formatScheduled, formatSent } from '../../lib/format';

function StatusBadge({ email }: { email: EmailListItem }) {
  switch (email.status) {
    case 'SCHEDULED':
      return (
        <Badge tone="orange" icon={<Clock className="size-3" />} className="w-[118px] justify-center">
          <span title={email.deferrals ? 'Moved to a later hour because the hourly limit was reached' : undefined}>{formatScheduled(email.scheduledAt)}</span>
        </Badge>
      );
    case 'SENDING':
      return (
        <Badge tone="orange" icon={<Loader2 className="size-3 animate-spin" />}>
          Sending
        </Badge>
      );
    case 'FAILED':
      return (
        <Badge tone="red" icon={<AlertCircle className="size-3" />}>
          Failed
        </Badge>
      );
    default:
      return <Badge tone="gray">Sent</Badge>;
  }
}

export function EmailRow({ email }: { email: EmailListItem }) {
  const patch = usePatchEmail();
  const showSentTime = email.status === 'SENT' || email.status === 'FAILED';

  return (
    <li className="group flex items-center border-b border-line last:border-b-0 hover:bg-neutral-50/70">
      <Link to={`/emails/${email.id}`} className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 pr-2">
        <span className="w-40 shrink-0 truncate text-[13px] font-medium text-neutral-900">To: {email.toEmail}</span>
        <StatusBadge email={email} />
        <span className="min-w-0 flex-1 truncate text-[13px]">
          <span className="font-semibold text-neutral-900">{email.subject}</span>
          <span className="text-neutral-500"> - {email.snippet}</span>
        </span>
        {showSentTime && email.sentAt && <time dateTime={email.sentAt} className="hidden shrink-0 text-xs text-neutral-500 sm:block">{formatSent(email.sentAt)}</time>}
      </Link>
      <button
        type="button"
        aria-label={email.starred ? 'Remove star' : 'Star email'}
        aria-pressed={email.starred}
        onClick={() => patch.mutate({ id: email.id, patch: { starred: !email.starred } })}
        className="mr-3 rounded-md p-1.5 text-neutral-400 hover:bg-neutral-100 hover:text-amber-500"
      >
        <Star className={cn('size-4', email.starred && 'fill-amber-400 text-amber-400')} />
      </button>
    </li>
  );
}

export function EmailRowSkeleton() {
  return (
    <li className="flex animate-pulse items-center gap-3 border-b border-line px-4 py-3.5" aria-hidden>
      <span className="h-3 w-40 rounded bg-neutral-100" />
      <span className="h-5 w-[118px] rounded-full bg-neutral-100" />
      <span className="h-3 flex-1 rounded bg-neutral-100" />
    </li>
  );
}

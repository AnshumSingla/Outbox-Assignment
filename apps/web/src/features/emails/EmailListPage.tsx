import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Clock, Inbox, RefreshCw, Search, SearchX, TriangleAlert } from 'lucide-react';
import { useEmails } from '../../api/hooks';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { IconButton } from '../../components/ui/IconButton';
import { cn } from '../../lib/cn';
import { useDebounce } from '../../lib/useDebounce';
import { EmailRow, EmailRowSkeleton } from './EmailRow';
import { EMPTY_FILTERS, FilterPopover, activeFilterCount, type ListFilters } from './FilterPopover';

const startOfDay = (d: string) => new Date(`${d}T00:00:00`).toISOString();
const endOfDay = (d: string) => new Date(`${d}T23:59:59.999`).toISOString();

export function EmailListPage({ tab }: { tab: 'scheduled' | 'sent' }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  const q = params.get('q') ?? '';
  const page = Number(params.get('page') ?? 1) || 1;
  const filters: ListFilters = useMemo(
    () => ({
      status: params.get('status') ?? '',
      senderId: params.get('senderId') ?? '',
      from: params.get('from') ?? '',
      to: params.get('to') ?? '',
      starred: params.get('starred') === '1',
      archived: params.get('archived') === '1',
    }),
    [params],
  );

  const patchParams = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) (v ? next.set(k, v) : next.delete(k));
    if (!('page' in changes)) next.delete('page'); // any filter change goes back to page 1
    setParams(next, { replace: true });
  };

  const setFilters = (f: ListFilters) =>
    patchParams({ status: f.status, senderId: f.senderId, from: f.from, to: f.to, starred: f.starred ? '1' : undefined, archived: f.archived ? '1' : undefined });

  const [text, setText] = useState(q);
  const debounced = useDebounce(text, 300);
  useEffect(() => {
    if (debounced.trim() !== q) patchParams({ q: debounced.trim() || undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const query = useEmails({
    tab,
    q: q || undefined,
    status: (filters.status || undefined) as 'SENT' | 'FAILED' | undefined,
    senderId: filters.senderId || undefined,
    from: filters.from ? startOfDay(filters.from) : undefined,
    to: filters.to ? endOfDay(filters.to) : undefined,
    starred: filters.starred || undefined,
    archived: filters.archived || undefined,
    page,
  });

  const filtered = !!q || activeFilterCount(filters) > 0;
  const data = query.data;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-3 flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-neutral-400" />
          <input
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={tab === 'scheduled' ? 'Search scheduled emails' : 'Search sent emails'}
            aria-label="Search emails"
            className="h-10 w-full rounded-full bg-surface pl-10 pr-4 text-[13px] placeholder:text-neutral-400"
          />
        </div>
        <FilterPopover tab={tab} value={filters} onChange={setFilters} />
        <IconButton label="Refresh" onClick={() => query.refetch()} disabled={query.isFetching}>
          <RefreshCw className={cn('size-4', query.isFetching && 'animate-spin')} />
        </IconButton>
      </div>

      <section aria-label={tab === 'scheduled' ? 'Scheduled emails' : 'Sent emails'} aria-busy={query.isFetching}>
        {!data && query.isError ? (
          <EmptyState
            icon={<TriangleAlert className="size-5" />}
            title="Could not load emails"
            hint={query.error.message}
            action={<Button variant="outline" onClick={() => query.refetch()}>Try again</Button>}
          />
        ) : !data ? (
          <ul>{Array.from({ length: 7 }, (_, i) => <EmailRowSkeleton key={i} />)}</ul>
        ) : data.items.length === 0 ? (
          filtered ? (
            <EmptyState
              icon={<SearchX className="size-5" />}
              title="No emails match your search"
              hint="Try different words or clear the filters."
              action={
                <Button
                  variant="outline"
                  onClick={() => {
                    setText('');
                    setParams(new URLSearchParams(), { replace: true });
                  }}
                >
                  Clear search and filters
                </Button>
              }
            />
          ) : tab === 'scheduled' ? (
            <EmptyState
              icon={<Clock className="size-5" />}
              title="No scheduled emails"
              hint="Emails you schedule will wait here until their send time."
              action={<Button onClick={() => navigate('/compose')}>Compose an email</Button>}
            />
          ) : (
            <EmptyState icon={<Inbox className="size-5" />} title="No sent emails yet" hint="Emails show up here once they have been sent or have failed." />
          )
        ) : (
          <ul className={cn(query.isPlaceholderData && 'opacity-60 transition-opacity')}>
            {data.items.map((email) => (
              <EmailRow key={email.id} email={email} />
            ))}
          </ul>
        )}
      </section>

      {data && data.total > data.pageSize && (
        <nav aria-label="Pagination" className="mt-3 flex items-center justify-end gap-2 text-xs text-neutral-500">
          <span>
            Page {page} of {totalPages} · {data.total} emails
          </span>
          <IconButton label="Previous page" disabled={page <= 1} onClick={() => patchParams({ page: String(page - 1) })}>
            <ChevronLeft className="size-4" />
          </IconButton>
          <IconButton label="Next page" disabled={page >= totalPages} onClick={() => patchParams({ page: String(page + 1) })}>
            <ChevronRight className="size-4" />
          </IconButton>
        </nav>
      )}
    </div>
  );
}

export { EMPTY_FILTERS };

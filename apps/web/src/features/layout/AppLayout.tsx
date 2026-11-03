import { useEffect } from 'react';
import { NavLink, Outlet, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { ChevronDown, Clock, Pencil, Send } from 'lucide-react';
import { qk, useCounts } from '../../api/hooks';
import { Avatar } from '../../components/ui/Avatar';
import { Button } from '../../components/ui/Button';
import { Logo } from '../../components/ui/Logo';
import { cn } from '../../lib/cn';
import { useUser } from '../auth/RequireAuth';
import { UserMenu } from './UserMenu';

const SLACK_RESULT: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Slack connected. Rate-limit alerts will now be posted there.' },
  cancelled: { ok: false, text: 'Slack connection was cancelled.' },
  error: { ok: false, text: 'Could not connect Slack. Try again.' },
};

function NavItem({ to, icon, label, count }: { to: string; icon: React.ReactNode; label: string; count: number | undefined }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        cn('flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] text-neutral-700 transition-colors hover:bg-neutral-50', isActive && 'bg-brand-50 font-semibold text-neutral-900')
      }
    >
      {icon}
      <span className="flex-1">{label}</span>
      <span className="text-[11px] tabular-nums text-neutral-500">{count ?? ''}</span>
    </NavLink>
  );
}

export function AppLayout() {
  const user = useUser();
  const navigate = useNavigate();
  const counts = useCounts();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();

  // Slack's OAuth callback bounces back here with ?slack=connected|cancelled|error
  useEffect(() => {
    const result = params.get('slack');
    if (!result) return;
    const msg = Object.hasOwn(SLACK_RESULT, result) ? SLACK_RESULT[result] : undefined; // not inherited keys like "constructor"
    if (msg) (msg.ok ? toast.success : toast.error)(msg.text, { id: 'slack-result' });
    qc.invalidateQueries({ queryKey: qk.me });
    params.delete('slack');
    setParams(params, { replace: true });
  }, [params, setParams, qc]);

  return (
    <div className="flex h-full flex-col md:flex-row">
      <aside className="flex shrink-0 flex-col gap-4 border-b border-line p-4 md:w-60 md:border-b-0 md:border-r-0">
        <div className="px-1">
          <Logo />
        </div>

        <UserMenu
          align="left"
          trigger={({ toggle, open }) => (
            <button type="button" onClick={toggle} aria-expanded={open} aria-haspopup="menu" className="flex w-full items-center gap-2.5 rounded-xl bg-surface p-2 text-left hover:bg-neutral-100">
              <Avatar name={user.name} src={user.avatarUrl} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-semibold">{user.name}</span>
                <span className="block truncate text-[10px] text-neutral-500">{user.email}</span>
              </span>
              <ChevronDown className="size-4 shrink-0 text-neutral-400" />
            </button>
          )}
        />

        <Button variant="outline" pill icon={<Pencil className="size-3.5" />} onClick={() => navigate('/compose')}>
          Compose
        </Button>

        <nav aria-label="Mailboxes" className="space-y-1">
          <p className="px-3 pb-1 text-[10px] text-neutral-400">Core</p>
          <NavItem to="/scheduled" icon={<Clock className="size-4" />} label="Scheduled" count={counts.data?.scheduled} />
          <NavItem to="/sent" icon={<Send className="size-4" />} label="Sent" count={counts.data?.sent} />
        </nav>
      </aside>

      <main className="min-w-0 flex-1 overflow-y-auto p-4 md:p-5 md:pl-2">
        <Outlet />
      </main>
    </div>
  );
}

import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ExternalLink, LogOut, Slack, Unplug } from 'lucide-react';
import { useDisconnectSlack, useLogout } from '../../api/hooks';
import { Avatar } from '../../components/ui/Avatar';
import { Popover } from '../../components/ui/Popover';
import { useUser } from '../auth/RequireAuth';

function MenuItem({ icon, onClick, href, children }: { icon: ReactNode; onClick?: () => void; href?: string; children: ReactNode }) {
  const cls = 'flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-[13px] text-neutral-700 hover:bg-neutral-100';
  if (href) {
    return (
      <a href={href} target="_blank" rel="noreferrer" className={cls}>
        {icon}
        {children}
      </a>
    );
  }
  return (
    <button type="button" onClick={onClick} className={cls}>
      {icon}
      {children}
    </button>
  );
}

/** Account menu: Slack connect/disconnect, queue dashboard, logout. `trigger` lets the sidebar and the detail header reuse it. */
export function UserMenu({ trigger, align = 'right' }: { trigger: (p: { open: boolean; toggle: () => void }) => ReactNode; align?: 'left' | 'right' }) {
  const user = useUser();
  const navigate = useNavigate();
  const logout = useLogout();
  const disconnect = useDisconnectSlack();

  return (
    <Popover align={align} className="w-64 p-1.5" trigger={trigger}>
      {(close) => (
        <>
          <div className="flex items-center gap-3 border-b border-line px-3 pb-3 pt-2">
            <Avatar name={user.name} src={user.avatarUrl} className="size-9" />
            <div className="min-w-0">
              <p className="truncate text-[13px] font-semibold">{user.name}</p>
              <p className="truncate text-xs text-neutral-500">{user.email}</p>
            </div>
          </div>
          <div className="py-1">
            {user.slackConnected ? (
              <MenuItem
                icon={<Unplug className="size-4" />}
                onClick={() => {
                  close();
                  disconnect.mutate(undefined, { onSuccess: () => toast.success('Slack disconnected'), onError: (e) => toast.error(e.message) });
                }}
              >
                Disconnect Slack ({user.slackChannel})
              </MenuItem>
            ) : (
              <MenuItem
                icon={<Slack className="size-4" />}
                onClick={() => {
                  window.location.href = '/api/integrations/slack/connect';
                }}
              >
                Connect Slack
              </MenuItem>
            )}
            {user.isAdmin && (
              <MenuItem icon={<ExternalLink className="size-4" />} href="/admin/queues">
                Queue dashboard
              </MenuItem>
            )}
            <MenuItem
              icon={<LogOut className="size-4" />}
              onClick={() => {
                close();
                logout.mutate(undefined, { onSuccess: () => navigate('/login', { replace: true }) });
              }}
            >
              Log out
            </MenuItem>
          </div>
        </>
      )}
    </Popover>
  );
}

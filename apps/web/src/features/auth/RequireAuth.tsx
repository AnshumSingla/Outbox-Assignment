import { createContext, useContext } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import type { UserDto } from '@reachinbox/shared';
import { useMe } from '../../api/hooks';
import { Spinner } from '../../components/ui/Spinner';
import { Button } from '../../components/ui/Button';

const UserContext = createContext<UserDto | null>(null);

/** The signed-in user. Only valid below <RequireAuth>. */
export function useUser(): UserDto {
  const user = useContext(UserContext);
  if (!user) throw new Error('useUser must be used inside <RequireAuth>');
  return user;
}

export function RequireAuth() {
  const me = useMe();
  const location = useLocation();

  if (me.isPending) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-6" />
      </div>
    );
  }
  if (me.isError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
        <p className="text-sm text-neutral-700">We could not reach the server.</p>
        <Button variant="outline" onClick={() => me.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  if (!me.data) return <Navigate to="/login" replace state={{ from: location.pathname }} />;

  return (
    <UserContext.Provider value={me.data}>
      <Outlet />
    </UserContext.Provider>
  );
}

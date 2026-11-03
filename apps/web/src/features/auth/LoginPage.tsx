import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { loginSchema, signupSchema } from '@reachinbox/shared';
import { useLogin, useMe, useSignup } from '../../api/hooks';
import { ApiError } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Logo } from '../../components/ui/Logo';

const GOOGLE_ERRORS: Record<string, string> = {
  google_denied: 'Google sign-in was cancelled.',
  google_state: 'The sign-in session expired. Try again.',
  google_unverified: 'That Google account has no verified email address.',
  google_failed: 'Google sign-in failed. Try again.',
  google_link_requires_login: 'An account with this email already exists. Log in with your email and password.',
};

function GoogleIcon() {
  return (
    <svg viewBox="0 0 48 48" className="size-4" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.6 5.9c4.4-4.1 7-10.1 7-17.6z" />
      <path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.6-5.9c-2.1 1.4-4.9 2.3-8.3 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z" />
    </svg>
  );
}

export function LoginPage() {
  const me = useMe();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const login = useLogin();
  const signup = useSignup();
  const pending = login.isPending || signup.isPending;

  useEffect(() => {
    const code = params.get('error');
    if (code) toast.error(GOOGLE_ERRORS[code] ?? 'Sign-in failed. Try again.', { id: 'login-error' });
  }, [params]);

  if (me.data) return <Navigate to="/scheduled" replace />;

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = mode === 'login' ? loginSchema.safeParse({ email, password }) : signupSchema.safeParse({ name, email, password });
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) errors[String(issue.path[0])] ??= issue.message;
      setFieldErrors(errors);
      return;
    }
    setFieldErrors({});
    const onError = (err: unknown) => {
      if (err instanceof ApiError && err.fields) setFieldErrors(err.fields);
      toast.error(err instanceof Error ? err.message : 'Something went wrong');
    };
    const onSuccess = () => navigate('/scheduled', { replace: true });
    if (mode === 'login') login.mutate(parsed.data as { email: string; password: string }, { onSuccess, onError });
    else signup.mutate(parsed.data as { name: string; email: string; password: string }, { onSuccess, onError });
  };

  const switchMode = () => {
    setMode((m) => (m === 'login' ? 'signup' : 'login'));
    setFieldErrors({});
  };

  return (
    <main className="flex min-h-full items-center justify-center bg-white px-4 py-10">
      <div className="w-full max-w-[400px] rounded-2xl border border-line p-8">
        <div className="mb-6 flex justify-center">
          <Logo />
        </div>
        <h1 className="mb-6 text-center text-2xl font-bold text-neutral-900">{mode === 'login' ? 'Login' : 'Create account'}</h1>

        <a
          href="/api/auth/google"
          className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-brand-50 text-[13px] font-medium text-neutral-800 transition-colors hover:bg-brand-100"
        >
          <GoogleIcon />
          Login with Google
        </a>

        <div className="my-5 flex items-center gap-3 text-[11px] text-neutral-400">
          <span className="h-px flex-1 bg-line" />
          or sign up through email
          <span className="h-px flex-1 bg-line" />
        </div>

        <form onSubmit={onSubmit} noValidate className="space-y-3">
          {mode === 'signup' && <Input placeholder="Full name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} error={fieldErrors.name} />}
          <Input type="email" placeholder="Email ID" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} error={fieldErrors.email} />
          <Input
            type="password"
            placeholder="Password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={fieldErrors.password}
          />
          <Button type="submit" size="lg" className="w-full" loading={pending}>
            {mode === 'login' ? 'Login' : 'Create account'}
          </Button>
        </form>

        <p className="mt-4 text-center text-xs text-neutral-500">
          {mode === 'login' ? 'New here?' : 'Already have an account?'}{' '}
          <button type="button" onClick={switchMode} className="font-medium text-brand-700 hover:underline">
            {mode === 'login' ? 'Create an account' : 'Log in'}
          </button>
        </p>
      </div>
    </main>
  );
}

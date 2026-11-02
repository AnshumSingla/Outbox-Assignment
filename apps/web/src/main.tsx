import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';
import { ApiError } from './api/client';
import { qk } from './api/hooks';
import { App } from './App';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 2000,
      refetchOnWindowFocus: true,
      // never retry auth/validation failures, only flaky network or 5xx
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
    },
  },
});

// A 401 anywhere (expired session) clears the user so <RequireAuth> sends them to /login.
queryClient.getQueryCache().subscribe((event) => {
  const err = event.type === 'updated' ? event.query.state.error : null;
  if (err instanceof ApiError && err.status === 401 && event.query.queryKey[0] !== 'me') queryClient.setQueryData(qk.me, null);
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
      <Toaster position="bottom-right" toastOptions={{ style: { fontSize: '13px' } }} />
    </QueryClientProvider>
  </StrictMode>,
);

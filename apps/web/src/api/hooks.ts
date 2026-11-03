import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  AppConfigDto,
  CreateCampaignResponse,
  EmailCounts,
  EmailDetail,
  EmailListItem,
  ListEmailsQuery,
  LoginInput,
  Paginated,
  PatchEmailInput,
  SenderDto,
  SignupInput,
  UserDto,
} from '@reachinbox/shared';
import { ApiError, json, request, toQuery } from './client';

export const qk = {
  me: ['me'] as const,
  config: ['config'] as const,
  senders: ['senders'] as const,
  counts: ['counts'] as const,
  emails: (params: object) => ['emails', params] as const,
  email: (id: string) => ['email', id] as const,
};

const POLL_MS = 5000;

// ---------- auth ----------
export function useMe() {
  return useQuery({
    queryKey: qk.me,
    // 401 is a normal answer here ("not logged in"), not an error.
    queryFn: async () => {
      try {
        return await request<UserDto>('/api/auth/me');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: 60_000,
    retry: false,
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: LoginInput) => request<UserDto>('/api/auth/login', json('POST', input)),
    onSuccess: (user) => qc.setQueryData(qk.me, user),
  });
}

export function useSignup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SignupInput) => request<UserDto>('/api/auth/signup', json('POST', input)),
    onSuccess: (user) => qc.setQueryData(qk.me, user),
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => request<void>('/api/auth/logout', { method: 'POST' }),
    onSuccess: () => {
      qc.clear();
      qc.setQueryData(qk.me, null);
    },
  });
}

export function useDisconnectSlack() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => request<void>('/api/integrations/slack', { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.me }),
  });
}

// ---------- reference data ----------
export const useConfig = () => useQuery({ queryKey: qk.config, queryFn: () => request<AppConfigDto>('/api/config'), staleTime: Infinity });
export const useSenders = () => useQuery({ queryKey: qk.senders, queryFn: () => request<SenderDto[]>('/api/senders'), staleTime: 5 * 60_000 });

// ---------- emails ----------
export const useCounts = () =>
  useQuery({ queryKey: qk.counts, queryFn: () => request<EmailCounts>('/api/emails/counts'), refetchInterval: POLL_MS });

export function useEmails(params: Partial<ListEmailsQuery> & { tab: 'scheduled' | 'sent' }) {
  return useQuery({
    queryKey: qk.emails(params),
    queryFn: () => request<Paginated<EmailListItem>>(`/api/emails${toQuery(params)}`),
    placeholderData: keepPreviousData,
    refetchInterval: POLL_MS,
  });
}

export const useEmail = (id: string) => useQuery({ queryKey: qk.email(id), queryFn: () => request<EmailDetail>(`/api/emails/${encodeURIComponent(id)}`) });

const refreshLists = (qc: QueryClient) => Promise.all([qc.invalidateQueries({ queryKey: ['emails'] }), qc.invalidateQueries({ queryKey: qk.counts })]);

export function usePatchEmail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: PatchEmailInput }) => request<EmailDetail>(`/api/emails/${id}`, json('PATCH', patch)),
    // Optimistic: flip the star immediately in every cached list and in the detail view.
    onMutate: async ({ id, patch }) => {
      qc.setQueriesData<Paginated<EmailListItem>>({ queryKey: ['emails'] }, (old) =>
        old ? { ...old, items: old.items.map((e) => (e.id === id ? { ...e, ...patch } : e)) } : old,
      );
      qc.setQueryData<EmailDetail>(qk.email(id), (old) => (old ? { ...old, ...patch } : old));
    },
    onSettled: () => refreshLists(qc),
  });
}

export function useDeleteEmail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request<void>(`/api/emails/${id}`, { method: 'DELETE' }),
    onSuccess: () => refreshLists(qc),
  });
}

export function useCreateCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ payload, files }: { payload: object; files: File[] }) => {
      const form = new FormData();
      form.set('payload', JSON.stringify(payload));
      files.forEach((f) => form.append('attachments', f));
      return request<CreateCampaignResponse>('/api/campaigns', { method: 'POST', body: form });
    },
    onSuccess: () => refreshLists(qc),
  });
}

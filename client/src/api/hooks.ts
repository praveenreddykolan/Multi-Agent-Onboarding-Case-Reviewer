import type {
  AgentResult,
  AutonomyMode,
  CaseStatus,
  CaseSummary,
  HumanAction,
  HumanDecisionAction,
  OnboardingCase,
  ReviewRun,
  RunEvent,
} from '@app/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './client';

/** How often to refresh while a review is running. */
export const LIVE_POLL_MS = 600;

export interface CaseListResponse {
  items: CaseSummary[];
  total: number;
  limit: number;
  offset: number;
}
export interface CaseDetailResponse {
  case: OnboardingCase;
  runs: ReviewRun[];
  humanActions: HumanAction[];
}
export interface RunDetailResponse {
  run: ReviewRun;
  agentResults: AgentResult[];
}

export const keys = {
  cases: (status?: CaseStatus, q?: string) => ['cases', status ?? 'all', q ?? ''] as const,
  caseDetail: (id: string) => ['case', id] as const,
  run: (runId: string) => ['run', runId] as const,
  trace: (runId: string) => ['trace', runId] as const,
};

export function useCases(status?: CaseStatus, q?: string) {
  const params = new URLSearchParams({ limit: '200' });
  if (status) params.set('status', status);
  if (q) params.set('q', q);
  return useQuery({
    queryKey: keys.cases(status, q),
    queryFn: () => api<CaseListResponse>(`/cases?${params}`),
    // Keep the list fresh while any case is being reviewed.
    refetchInterval: (query) =>
      query.state.data?.items.some((c) => c.status === 'IN_REVIEW') ? LIVE_POLL_MS * 2 : false,
  });
}

export function useCaseDetail(id: string) {
  return useQuery({
    queryKey: keys.caseDetail(id),
    queryFn: () => api<CaseDetailResponse>(`/cases/${encodeURIComponent(id)}`),
    refetchInterval: (query) => (query.state.data?.case.status === 'IN_REVIEW' ? LIVE_POLL_MS : false),
  });
}

export function useRun(runId: string | undefined) {
  return useQuery({
    queryKey: keys.run(runId ?? ''),
    queryFn: () => api<RunDetailResponse>(`/runs/${runId}`),
    enabled: !!runId,
    refetchInterval: (query) => (query.state.data?.run.status === 'RUNNING' ? LIVE_POLL_MS : false),
  });
}

export function useTrace(runId: string | undefined, live: boolean) {
  return useQuery({
    queryKey: keys.trace(runId ?? ''),
    queryFn: () => api<{ items: RunEvent[] }>(`/runs/${runId}/trace`),
    enabled: !!runId,
    refetchInterval: live ? LIVE_POLL_MS : false,
  });
}

export function useStartReview(caseId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (mode: AutonomyMode | undefined) =>
      api<{ runId: string }>(`/cases/${encodeURIComponent(caseId)}/reviews`, {
        method: 'POST',
        body: mode ? { mode } : {},
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.caseDetail(caseId) });
      void qc.invalidateQueries({ queryKey: ['cases'] });
    },
  });
}

export function useDecision(caseId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { action: HumanDecisionAction; reviewer: string; comment: string }) =>
      api<{ case: OnboardingCase; action: HumanAction }>(`/cases/${encodeURIComponent(caseId)}/decision`, {
        method: 'POST',
        body,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.caseDetail(caseId) });
      void qc.invalidateQueries({ queryKey: ['cases'] });
    },
  });
}

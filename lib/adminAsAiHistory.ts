import { supabase } from './supabase';

export type AdminAsAiFilter =
  | 'all'
  | 'ai_only'
  | 'inquiry'
  | 'self_repair'
  | 'complex'
  | 'expert_required'
  | 'needs_more_info'
  | 'emergency'
  | 'completed'
  | 'failed';

export type AdminAsAiHistoryItem = {
  id: string;
  user_id: string;
  user: { display_name: string | null; email: string | null } | null;
  created_at: string;
  status: string;
  error_message: string | null;
  model: string | null;
  input_payload: Record<string, any>;
  result: Record<string, any> | null;
  media_count: number;
  estimate_request_id: number | null;
};

export type AdminAsAiUserSummary = {
  user_id: string;
  user: { display_name: string | null; email: string | null } | null;
  analysis_count: number;
  completed_count: number;
  failed_count: number;
  inquiry_count: number;
  latest_at: string;
};

export type AdminAsAiUserSort = 'most_used' | 'least_used';

export type AdminAsAiMedia = {
  sort_order: number;
  path: string;
  mime_type: string;
  bytes: number;
  duration_seconds: number | null;
};

export type AdminAsAiDetail = AdminAsAiHistoryItem & {
  completed_at: string | null;
  error_message: string | null;
  home: Record<string, any> | null;
  media: AdminAsAiMedia[];
  estimate_request: Record<string, any> | null;
};

async function invoke<T>(body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const { data, error } = await supabase.functions.invoke('admin-as-ai-history', { body, signal });
  let payload = data;
  if (typeof error?.context?.json === 'function') {
    try {
      payload = await error.context.json();
    } catch { /* Gateway errors are not always JSON. */ }
  }
  if (error || payload?.error) {
    const message = typeof payload?.error === 'string' ? payload.error : error?.message;
    const isUserHistory = body.action === 'search-users' || body.action === 'user-history';
    // An older Edge Function falls through to analysis ID validation for unknown actions.
    if (isUserHistory && (
      message === '분석 ID가 올바르지 않습니다.'
      || message === '지원하지 않는 작업입니다.'
      || payload?.code === 'UNSUPPORTED_ACTION'
    )) {
      throw new Error('AI 사용내역 서버 업데이트가 필요합니다. 관리자 AI 사용내역 함수를 다시 배포해 주세요.');
    }
    throw new Error(message || 'AI 사용내역을 불러오지 못했습니다.');
  }
  return data as T;
}

export function fetchAdminAsAiHistory(filter: AdminAsAiFilter, offset = 0) {
  return invoke<{ items: AdminAsAiHistoryItem[]; has_more: boolean }>({
    action: 'list', filter, offset, limit: 30,
  });
}

export function fetchAdminAsAiUsers({
  search = '', sort = 'most_used', offset = 0, signal,
}: { search?: string; sort?: AdminAsAiUserSort; offset?: number; signal?: AbortSignal } = {}) {
  return invoke<{ users: AdminAsAiUserSummary[]; has_more: boolean }>({
    action: 'search-users', search: search.trim(), sort, offset, limit: 30,
  }, signal);
}

export function fetchAdminAsAiUserHistory(userId: string, offset = 0, signal?: AbortSignal) {
  return invoke<{
    user_id: string;
    user: AdminAsAiUserSummary['user'];
    total: number;
    items: AdminAsAiHistoryItem[];
    has_more: boolean;
  }>({ action: 'user-history', user_id: userId, offset, limit: 30 }, signal);
}

export function fetchAdminAsAiDetail(id: string) {
  return invoke<{ detail: AdminAsAiDetail }>({ action: 'detail', id });
}

export function fetchAdminAsAiMediaUrl(id: string, path: string) {
  return invoke<{ signed_url: string; expires_in: number }>({ action: 'media-url', id, path });
}

export function deleteAdminAsAiAnalysis(id: string) {
  return invoke<{ deleted: true }>({ action: 'delete-analysis', id });
}

export function deleteAdminEstimateRequest(id: number) {
  return invoke<{ deleted: true }>({ action: 'delete-estimate', estimate_request_id: id });
}

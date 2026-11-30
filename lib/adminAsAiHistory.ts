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
  model: string | null;
  input_payload: Record<string, any>;
  result: Record<string, any> | null;
  media_count: number;
  estimate_request_id: number | null;
};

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

async function invoke<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('admin-as-ai-history', { body });
  if (error) {
    let message = error.message;
    if (error.context instanceof Response) {
      try {
        const payload = await error.context.json();
        if (typeof payload?.error === 'string') message = payload.error;
      } catch { /* Gateway errors are not always JSON. */ }
    }
    throw new Error(message || 'AI 사용내역을 불러오지 못했습니다.');
  }
  if (data?.error) throw new Error(data.error);
  return data as T;
}

export function fetchAdminAsAiHistory(filter: AdminAsAiFilter, offset = 0) {
  return invoke<{ items: AdminAsAiHistoryItem[]; has_more: boolean }>({
    action: 'list', filter, offset, limit: 30,
  });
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

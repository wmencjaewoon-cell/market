import type { ImagePickerAsset } from 'expo-image-picker';
import { AS_MEDIA_BUCKET, parseAnalysisInput, type AsAnalysisInput, type AsAnalysisRecord, type AsMediaSpec } from '../supabase/functions/_shared/asAnalysis';
import { readMediaAsset, uploadMediaAsset } from './mediaUpload';
import { supabase } from './supabase';

export * from '../supabase/functions/_shared/asAnalysis';

export class AsAnalysisRequestError extends Error {
  constructor(message: string, readonly code: string | null = null) {
    super(message);
    this.name = 'AsAnalysisRequestError';
  }

  get needsNewAnalysis(): boolean {
    if (this.code) return this.code === 'ANALYSIS_RETRY_LIMIT' || this.code === 'ANALYSIS_EXPIRED';
    // Older deployed functions returned only these messages. Do not reset IDs
    // for quota, in-flight requests or ambiguous network failures.
    return this.message.startsWith('이 분석의 재시도 횟수를 초과했습니다.') || this.message.startsWith('첨부 대기 시간이 지났습니다.');
  }
}

function analysisRequestError(payload: unknown, fallback: string): AsAnalysisRequestError {
  const data = payload as { error?: unknown; code?: unknown } | null;
  return new AsAnalysisRequestError(
    typeof data?.error === 'string' && data.error ? data.error : fallback,
    typeof data?.code === 'string' ? data.code : null,
  );
}

async function invokeAnalysis(body: Record<string, unknown>) {
  // Edge requests only prepare/start/status work; Ollama continues independently.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  let response;
  try { response = await supabase.functions.invoke('analyze-as-issue', { body, signal: controller.signal }); }
  finally { clearTimeout(timeout); }
  const { data, error } = response;
  if (error) {
    let payload: unknown;
    if (error.context instanceof Response) {
      try { payload = await error.context.json(); } catch { /* Gateway responses need not be JSON. */ }
    }
    throw analysisRequestError(payload, 'AI 분석 서버에 연결하지 못했습니다. 잠시 후 다시 시도하거나 바로 상담을 요청해 주세요.');
  }
  if (data?.error || !data?.analysis) throw analysisRequestError(data, '분석 결과를 확인하지 못했습니다.');
  return data as { analysis: AsAnalysisRecord; media?: (AsMediaSpec & { path: string })[] };
}

export async function getAnalysisStatus(id: string) {
  return (await invokeAnalysis({ action: 'status', id })).analysis;
}

export class AsAnalysisPollingTimeoutError extends Error {
  constructor(readonly analysisId: string) {
    super('AI 분석이 계속 진행 중입니다. 잠시 후 결과를 다시 확인해 주세요.');
    this.name = 'AsAnalysisPollingTimeoutError';
  }
}

function pollingDelay(milliseconds: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const aborted = () => Object.assign(new Error('Polling aborted'), { name: 'AbortError' });
    if (signal?.aborted) { reject(aborted()); return; }
    const timeout = setTimeout(resolve, milliseconds);
    signal?.addEventListener('abort', () => {
      clearTimeout(timeout);
      reject(aborted());
    }, { once: true });
  });
}

export async function pollAnalysisUntilComplete(id: string, options: {
  intervalMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (analysis: AsAnalysisRecord) => void;
} = {}): Promise<AsAnalysisRecord> {
  const intervalMs = Math.max(250, options.intervalMs ?? 2000);
  const timeoutMs = Math.max(intervalMs, options.timeoutMs ?? 5 * 60 * 1000);
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (options.signal?.aborted) throw Object.assign(new Error('Polling aborted'), { name: 'AbortError' });
    const analysis = await getAnalysisStatus(id);
    options.onProgress?.(analysis);
    if (analysis.status === 'completed') return analysis;
    if (analysis.status === 'failed') {
      throw new AsAnalysisRequestError(analysis.error_message || 'AI 분석에 실패했습니다. 다시 시도해 주세요.');
    }
    await pollingDelay(Math.min(intervalMs, timeoutMs - (Date.now() - startedAt)), options.signal);
  }
  throw new AsAnalysisPollingTimeoutError(id);
}

export async function clarifyAsAnalysis(options: {
  id: string;
  value: string;
  onProgress: (label: string) => void;
}): Promise<AsAnalysisRecord> {
  const value =
    options.value.trim();

  if (
    !/^[a-z0-9]+(?:_[a-z0-9]+)*$/
      .test(value)
  ) {
    throw new Error(
      '추가 확인 답변이 올바르지 않습니다.',
    );
  }

  const current =
    await getAnalysisStatus(
      options.id,
    );

  if (
    current.status === 'completed'
    && current.result
    && current.result.recommended_action
      !== 'needs_more_info'
  ) {
    return current;
  }

  /*
   * 이미 두 번째 분석이 진행 중이면
   * analyze를 다시 호출하지 않는다.
   */
  if (
    current.status
      === 'processing'
  ) {
    options.onProgress(
      '추가 답변으로 최종 분석 중...',
    );

    return await pollAnalysisUntilComplete(
      options.id,
      {
        intervalMs: 2000,

        timeoutMs:
          5 * 60 * 1000,

        onProgress:
          analysis => {
            if (
              analysis.status
                === 'processing'
            ) {
              options.onProgress(
                '추가 답변으로 최종 분석 중...',
              );
            }
          },
      },
    );
  }

  if (
    current.status === 'completed'
    && current.result
      ?.recommended_action
      === 'needs_more_info'
  ) {
    options.onProgress(
      '추가 답변 반영 중...',
    );

    await invokeAnalysis({
      action: 'clarify',

      id:
        options.id,

      value,
    });
  }

  options.onProgress(
    '추가 답변으로 최종 분석 중...',
  );

  const started =
    await invokeAnalysis({
      action: 'analyze',

      id:
        options.id,
    });

  if (
    started.analysis.status
      === 'completed'
  ) {
    return started.analysis;
  }

  if (
    started.analysis.status
      === 'failed'
  ) {
    throw new AsAnalysisRequestError(
      started.analysis.error_message
      || 'AI 분석에 실패했습니다. 다시 시도해 주세요.',
    );
  }

  return await pollAnalysisUntilComplete(
    options.id,
    {
      intervalMs: 2000,

      timeoutMs:
        5 * 60 * 1000,

      onProgress:
        analysis => {
          if (
            analysis.status
              === 'processing'
          ) {
            options.onProgress(
              '추가 답변으로 최종 분석 중...',
            );
          }
        },
    },
  );
}

export async function runAsAnalysis(options: {
  id: string;
  input: Omit<AsAnalysisInput, 'media'>;
  assets: ImagePickerAsset[];
  onProgress: (label: string) => void;
}): Promise<AsAnalysisRecord> {
  const media: AsMediaSpec[] = [];

  for (const asset of options.assets) {
    const {
      format,
      bytes,
    } = await readMediaAsset(
      asset,
    );

    media.push({
      mime_type:
        format.contentType,

      bytes,

      duration_seconds:
        format.kind === 'video'
        && asset.duration
          ? asset.duration / 1000
          : null,
    });
  }

  const input =
    parseAnalysisInput({
      ...options.input,
      media,
    });

  options.onProgress(
    '분석 준비 중...',
  );

  const prepared =
    await invokeAnalysis({
      action: 'prepare',
      id: options.id,
      input,
    });

  if (
    prepared.analysis.status
      === 'completed'
  ) {
    return prepared.analysis;
  }

  /*
   * 이미 processing이라면
   * 서버에서 AI 분석이 진행 중인 상태다.
   *
   * analyze를 다시 호출하지 않고
   * 기존 작업 결과를 기다린다.
   */
  if (
    prepared.analysis.status
      === 'processing'
  ) {
    options.onProgress(
      'AI가 사진과 영상을 분석하고 있습니다...',
    );

    return await pollAnalysisUntilComplete(
      options.id,
      {
        intervalMs: 2000,
        timeoutMs:
          5 * 60 * 1000,

        onProgress:
          analysis => {
            if (
              analysis.status
                === 'processing'
            ) {
              options.onProgress(
                'AI가 사진과 영상을 분석하고 있습니다...',
              );
            }
          },
      },
    );
  }

  if (
    prepared.media?.length
      !== options.assets.length
  ) {
    throw new Error(
      '첨부 준비에 실패했습니다. 다시 시도해 주세요.',
    );
  }

  for (
    let index = 0;
    index < options.assets.length;
    index += 1
  ) {
    options.onProgress(
      `비공개 첨부 업로드 ${
        index + 1
      }/${options.assets.length}`,
    );

    const path =
      prepared.media[index].path;

    try {
      await uploadMediaAsset(
        AS_MEDIA_BUCKET,
        path.slice(
          0,
          path.lastIndexOf('.'),
        ),
        options.assets[index],
      );
    } catch (error) {
      const storageError =
        error as {
          statusCode?: string;
          message?: string;
        };

      if (
        String(
          storageError.statusCode,
        ) !== '409'
        && storageError.message
          !== 'The resource already exists'
      ) {
        throw error;
      }
    }
  }

  options.onProgress(
    options.assets.length
      ? '사진·영상과 증상 분석 중...'
      : '작성한 증상 분석 중...',
  );

  const started =
    await invokeAnalysis({
      action: 'analyze',
      id: options.id,
    });

  /*
   * 서버 안전정책만으로 바로 결과가
   * 결정된 경우에는 completed가
   * 즉시 올 수도 있다.
   */
  if (
    started.analysis.status
      === 'completed'
  ) {
    return started.analysis;
  }

  if (
    started.analysis.status
      === 'failed'
  ) {
    throw new AsAnalysisRequestError(
      started.analysis.error_message
      || 'AI 분석에 실패했습니다. 다시 시도해 주세요.',
    );
  }

  options.onProgress(
    'AI가 사진과 영상을 분석하고 있습니다...',
  );

  return await pollAnalysisUntilComplete(
    options.id,
    {
      intervalMs: 2000,

      timeoutMs:
        5 * 60 * 1000,

      onProgress:
        analysis => {
          if (
            analysis.status
              === 'processing'
          ) {
            options.onProgress(
              'AI가 사진과 영상을 분석하고 있습니다...',
            );
          }
        },
    },
  );
}

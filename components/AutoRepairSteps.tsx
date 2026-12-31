import { useEffect, useState } from 'react';
import {
    Image,
    Linking,
    Text,
    View,
} from 'react-native';

import { useAppTheme } from '../hooks/use-app-theme';
import type { AsAnalysisResult } from '../lib/asAnalysis';
import { supabase } from '../lib/supabase';

import {
    stepPhoto,
    type AsResource,
} from '../supabase/functions/_shared/asResources';

type Props = {
  analysisId?: string;
  result: AsAnalysisResult;
  steps: string[];
  heading?: string;
};

export default function AutoRepairSteps({
  analysisId,
  result,
  steps,
  heading = '셀프 수리 방법',
}: Props) {
  const theme = useAppTheme();

  const queries = steps.map(step =>
    stepPhoto(result, step)
  );

  const batch = JSON.stringify([
    analysisId,
    ...queries,
  ]);

  const [photos, setPhotos] = useState<
    Record<string, AsResource | null>
  >({});

  useEffect(() => {
    const [id, ...items] =
      JSON.parse(batch) as string[];

    if (!id) return;

    const queue = [
      ...new Set(items.filter(Boolean)),
    ];

    const controller = new AbortController();
    const { signal } = controller;

    setPhotos({});

    async function load() {
      while (!signal.aborted && queue.length) {
        const item = queue.shift()!;

        let photo: AsResource | null = null;

        try {
          const { data, error } =
            await supabase.functions.invoke(
              'analyze-as-issue',
              {
                body: {
                  action: 'resources',
                  id,
                  kind: 'images',
                  item,
                },
                signal,
              }
            );

          const first = data?.resources?.[0];

          if (
            !error &&
            first?.image &&
            first.url
          ) {
            photo = first;
          }
        } catch {
          if (signal.aborted) return;
        }

        if (!signal.aborted) {
          setPhotos(prev => ({
            ...prev,
            [batch + item]: photo,
          }));
        }
      }
    }

    // 동시에 최대 2개 이미지 검색
    void load();
    void load();

    return () => controller.abort();
  }, [batch]);

  return (
    <View style={{ gap: 14 }}>
      <Text
        style={{
          color: theme.text,
          fontSize: 17,
          fontWeight: '700',
        }}
      >
        {heading}
      </Text>

      {steps.map((text, i) => {
        const parts =
          /^([^:：\n]{1,45})[:：]\s*(.+)$/s.exec(text);

        const query = queries[i];
        const k = batch + query;
        const photo = photos[k];

        return (
          <View
            key={i}
            style={{
              gap: 8,
              padding: 14,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: theme.border,
              backgroundColor: theme.surface,
            }}
          >
            {heading !== '완료 확인' ? <Text style={{ color: theme.primary, fontSize: 13, fontWeight: '700' }}>
              STEP {i + 1}
            </Text> : null}

            <Text
              selectable
              style={{
                color: theme.text,
                fontSize: 16,
                fontWeight: '700',
                lineHeight: 24,
              }}
            >
              {parts ? parts[1] : text}
            </Text>

            {parts && (
              <Text
                selectable
                style={{
                  color: theme.text,
                  fontSize: 14,
                  lineHeight: 23,
                }}
              >
                {parts[2].replace(/\s+(?=(?:주의|완료 확인)\s*·)/g, '\n\n')}
              </Text>
            )}

            {analysisId &&
            query &&
            photo === undefined ? (
              <Text
                style={{
                  color: theme.textMuted,
                  fontSize: 13,
                }}
              >
                참고 사진을 찾고 있어요…
              </Text>
            ) : null}

            {photo?.image ? (
              <>
                <Image
                  source={{
                    uri: photo.image,
                  }}
                  resizeMode="contain"
                  accessibilityLabel={photo.title}
                  style={{
                    width: '100%',
                    height: 210,
                    borderRadius: 10,
                  }}
                  onError={() =>
                    setPhotos(prev => ({
                      ...prev,
                      [k]: null,
                    }))
                  }
                />

                <Text
                  accessibilityRole="link"
                  style={{
                    color: theme.primary,
                    fontSize: 12,
                    lineHeight: 18,
                  }}
                  onPress={() =>
                    void Linking.openURL(
                      photo.url
                    ).catch(() => {})
                  }
                >
                  참고 사진 · {photo.title} · 출처 보기
                </Text>
              </>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}
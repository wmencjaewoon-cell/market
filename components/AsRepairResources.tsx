import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Linking, Text, TouchableOpacity, View } from 'react-native';
import { useAppTheme } from '../hooks/use-app-theme';
import type { AsAnalysisResult } from '../lib/asAnalysis';
import { supabase } from '../lib/supabase';
import { resourceItems, type AsResource, type AsResourceKind } from '../supabase/functions/_shared/asResources';

export default function AsRepairResources({ analysisId, result }: { analysisId: string; result: AsAnalysisResult }) {
  return <View style={{ gap: 12 }}>
    <ResourceSection analysisId={analysisId} kind="images" items={resourceItems(result, 'images')} />
    <ResourceSection analysisId={analysisId} kind="products" items={resourceItems(result, 'products')} />
  </View>;
}

function ResourceSection({ analysisId, kind, items }: { analysisId: string; kind: AsResourceKind; items: string[] }) {
  const theme = useAppTheme();
  const request = useRef<AbortController | null>(null);
  const [selection, setSelection] = useState('');
  const [links, setLinks] = useState<AsResource[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => () => request.current?.abort(), []);

  const search = async (item: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setSelection(item); setLinks(null); setError('');
    try {
      const { data, error } = await supabase.functions.invoke('analyze-as-issue', {
        body: { action: 'resources', id: analysisId, kind, item }, signal: controller.signal,
      });
      if (error || !Array.isArray(data?.resources)) throw new Error();
      if (!controller.signal.aborted) setLinks(data.resources);
    } catch {
      if (!controller.signal.aborted) setError('검색하지 못했어요. 품목을 눌러 다시 시도해 주세요.');
    }
  };

  if (!items.length) return null;
  const title = kind === 'images' ? '참고 이미지' : '온라인 상품';
  return <View style={{ gap: 6 }}>
    <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700' }}>{title}</Text>
    <Text style={{ color: theme.textMuted, lineHeight: 20, fontSize: 13 }}>{kind === 'images'
      ? '항목을 누르면 외부 검색 이미지를 불러옵니다. 실제 모양과 다를 수 있어요.'
      : '품목을 눌러 판매처를 찾아보세요. 구매 전 규격과 호환성을 확인해 주세요.'}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {items.map(item => <TouchableOpacity key={item} accessibilityRole="button" accessibilityLabel={item + ' ' + title}
        onPress={() => void search(item)} style={{ maxWidth: '100%', minHeight: 44, justifyContent: 'center',
          borderWidth: 1, borderRadius: 8, padding: 10, borderColor: selection === item ? theme.primary : theme.border }}>
        <Text style={{ color: theme.primary }}>{item}</Text>
      </TouchableOpacity>)}
    </View>
    {selection ? error ? <Text style={{ color: theme.textMuted }}>{error}</Text>
      : !links ? <ActivityIndicator color={theme.primary} />
      : !links.length ? <Text style={{ color: theme.textMuted }}>관련 결과가 없어요.</Text>
      : links.map(link => <TouchableOpacity key={link.url} accessibilityRole="link"
        onPress={() => void Linking.openURL(link.url).catch(() => setError('출처를 열 수 없어요.'))}
        style={{ flexDirection: 'row', minHeight: 44, alignItems: 'center', gap: 10 }}>
        {link.image ? <Image source={{ uri: link.image }} style={{ width: 92, height: 76, borderRadius: 6 }} resizeMode="contain" /> : null}
        <Text style={{ flex: 1, color: theme.primary, lineHeight: 21, textDecorationLine: 'underline' }}>{link.title}</Text>
      </TouchableOpacity>) : null}
  </View>;
}

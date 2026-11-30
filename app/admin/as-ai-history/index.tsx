import Ionicons from '@expo/vector-icons/Ionicons';
import { router, Stack, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../../hooks/use-app-theme';
import { fetchAdminAsAiHistory, type AdminAsAiFilter, type AdminAsAiHistoryItem } from '../../../lib/adminAsAiHistory';

const filters: { key: AdminAsAiFilter; label: string }[] = [
  { key: 'all', label: '전체' }, { key: 'ai_only', label: 'AI만 사용' }, { key: 'inquiry', label: '문의까지 진행' },
  { key: 'self_repair', label: 'self_repair' }, { key: 'complex', label: 'complex' },
  { key: 'expert_required', label: 'expert_required' }, { key: 'needs_more_info', label: 'needs_more_info' },
  { key: 'emergency', label: 'emergency' }, { key: 'completed', label: 'completed' }, { key: 'failed', label: 'failed' },
];

function userLabel(item: AdminAsAiHistoryItem) {
  return item.user?.display_name || item.user?.email || item.user_id;
}

export default function AdminAsAiHistoryScreen() {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(theme, insets.bottom), [theme, insets.bottom]);
  const [filter, setFilter] = useState<AdminAsAiFilter>('all');
  const [items, setItems] = useState<AdminAsAiHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  const lock = useRef(false);
  const itemCount = useRef(0);

  const load = useCallback(async (more = false, nextFilter = filter) => {
    if (lock.current) return;
    lock.current = true;
    const version = ++revision.current;
    if (more) setLoadingMore(true); else setLoading(true);
    setError('');
    try {
      const offset = more ? itemCount.current : 0;
      const result = await fetchAdminAsAiHistory(nextFilter, offset);
      if (version !== revision.current) return;
      setItems(previous => {
        const next = more ? [...previous, ...result.items] : result.items;
        itemCount.current = next.length;
        return next;
      });
      setHasMore(result.has_more);
    } catch (cause) {
      if (version === revision.current) setError((cause as Error).message);
    } finally {
      if (version === revision.current) { setLoading(false); setLoadingMore(false); }
      lock.current = false;
    }
  }, [filter]);

  useFocusEffect(useCallback(() => {
    void load(false);
    return () => { revision.current += 1; lock.current = false; };
  }, [load]));

  const changeFilter = (next: AdminAsAiFilter) => {
    if (next === filter) return;
    itemCount.current = 0; setItems([]); setHasMore(false); setFilter(next);
  };

  return <View style={styles.screen}>
    <Stack.Screen options={{ title: 'AI 사용내역', headerShown: true, headerTitleAlign: 'center' }} />
    <FlatList
      data={items}
      keyExtractor={item => item.id}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading && items.length > 0} onRefresh={() => void load(false)} tintColor={theme.primary} />}
      ListHeaderComponent={<View style={styles.header}>
        <Text style={styles.title}>전체 사용자 AI 분석 기록</Text>
        <Text style={styles.help}>집 주소는 목록에 표시하지 않습니다. 상세 열람은 관리자 권한을 서버에서 다시 확인합니다.</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
          {filters.map(option => <TouchableOpacity key={option.key} style={[styles.chip, filter === option.key && styles.chipActive]} onPress={() => changeFilter(option.key)}>
            <Text style={[styles.chipText, filter === option.key && styles.chipTextActive]}>{option.label}</Text>
          </TouchableOpacity>)}
        </ScrollView>
        {error ? <TouchableOpacity style={styles.retry} onPress={() => void load(false)}><Ionicons name="refresh-outline" size={18} color={theme.primary} /><Text style={styles.error}>{error} 다시 시도</Text></TouchableOpacity> : null}
      </View>}
      ListEmptyComponent={!loading && !error ? <Text style={styles.help}>조건에 맞는 AI 사용내역이 없습니다.</Text> : null}
      renderItem={({ item }) => {
        const input = item.input_payload || {};
        const result = item.result || {};
        const question = input.description || (Array.isArray(input.symptoms) ? input.symptoms.join(', ') : '') || '입력 내용 없음';
        return <TouchableOpacity style={styles.card} accessibilityRole="button" onPress={() => router.push(`/admin/as-ai-history/${item.id}` as any)}>
          <View style={styles.row}><Text style={styles.cardTitle} numberOfLines={1}>{result.issue_area || (item.status === 'failed' ? '분석 실패' : '분석 진행 기록')}</Text><Ionicons name="chevron-forward" size={20} color={theme.textMuted} /></View>
          <Text style={styles.meta}>{new Date(item.created_at).toLocaleString('ko-KR')} · {userLabel(item)}</Text>
          <Text style={styles.meta}>카테고리: {Array.isArray(input.categories) && input.categories.length ? input.categories.join(', ') : '-'}</Text>
          <Text style={styles.question} numberOfLines={3}>{question}</Text>
          <View style={styles.badges}>
            <Text style={styles.badge}>첨부 {item.media_count}개</Text><Text style={styles.badge}>{item.status}</Text>
            <Text style={styles.badge}>{result.recommended_action || '결과 없음'}</Text>
            <Text style={[styles.badge, item.estimate_request_id ? styles.inquiry : styles.aiOnly]}>{item.estimate_request_id ? '문의 접수' : 'AI만 사용'}</Text>
          </View>
          <Text style={styles.meta}>사용 모델: {item.model || '-'}</Text>
        </TouchableOpacity>;
      }}
      ListFooterComponent={<View style={styles.footer}>
        {loading && items.length === 0 ? <ActivityIndicator color={theme.primary} /> : null}
        {hasMore ? <TouchableOpacity style={styles.more} disabled={loadingMore} onPress={() => void load(true)}>{loadingMore ? <ActivityIndicator color={theme.primaryText} /> : <Text style={styles.moreText}>이전 기록 더 보기</Text>}</TouchableOpacity> : null}
      </View>}
    />
  </View>;
}

function makeStyles(theme: ReturnType<typeof useAppTheme>, bottom: number) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.background },
    content: { width: '100%', maxWidth: 900, alignSelf: 'center', padding: 16, paddingBottom: bottom + 32, flexGrow: 1 },
    header: { gap: 10, marginBottom: 14 }, title: { color: theme.text, fontSize: 20, fontWeight: '800' },
    help: { color: theme.textMuted, fontSize: 13, lineHeight: 20 }, filters: { gap: 8, paddingVertical: 4 },
    chip: { borderWidth: 1, borderColor: theme.border, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: theme.surface },
    chipActive: { backgroundColor: theme.primary, borderColor: theme.primary }, chipText: { color: theme.text, fontSize: 12, fontWeight: '700' }, chipTextActive: { color: theme.primaryText },
    retry: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 }, error: { color: theme.danger, flex: 1 },
    card: { backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border, borderRadius: 12, padding: 15, marginBottom: 12, gap: 7 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8 }, cardTitle: { color: theme.text, fontSize: 16, fontWeight: '800', flex: 1 },
    meta: { color: theme.textMuted, fontSize: 12, lineHeight: 18 }, question: { color: theme.text, fontSize: 14, lineHeight: 21 },
    badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 }, badge: { color: theme.text, backgroundColor: theme.surfaceMuted, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 999, fontSize: 11, fontWeight: '700' },
    inquiry: { color: theme.successText, backgroundColor: theme.successBg }, aiOnly: { color: theme.warningText, backgroundColor: theme.warningBg },
    footer: { gap: 12, paddingVertical: 10 }, more: { backgroundColor: theme.primary, minHeight: 46, borderRadius: 10, alignItems: 'center', justifyContent: 'center' }, moreText: { color: theme.primaryText, fontWeight: '800' },
  });
}

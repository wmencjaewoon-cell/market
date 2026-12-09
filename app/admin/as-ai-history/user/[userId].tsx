import Ionicons from '@expo/vector-icons/Ionicons';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../../../hooks/use-app-theme';
import { fetchAdminAsAiUserHistory, type AdminAsAiHistoryItem, type AdminAsAiUserSummary } from '../../../../lib/adminAsAiHistory';

const statusLabels: Record<string, string> = {
  completed: '완료', failed: '실패', processing: '분석 중', uploading: '첨부 준비 중',
};

type UserPage = {
  userId: string;
  user: AdminAsAiUserSummary['user'];
  total: number;
  items: AdminAsAiHistoryItem[];
  nextOffset: number | null;
};

function textList(value: unknown) {
  if (!Array.isArray(value)) return '';
  return value.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim()] : []).join(' · ');
}

function textValue(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function answerFor(item: AdminAsAiHistoryItem) {
  const result = item.result || {};
  return textValue(result.problem_summary)
    || textValue(result.reason)
    || textValue(result.clarification?.question)
    || textValue(item.error_message)
    || (item.status === 'processing' ? 'AI 분석이 진행 중입니다.' : '저장된 AI 답변이 없습니다.');
}

export default function AdminAsAiUserHistoryScreen() {
  const { userId } = useLocalSearchParams<{ userId: string }>();
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(theme, insets.bottom), [theme, insets.bottom]);
  const [page, setPage] = useState<UserPage | null>(null);
  const [loading, setLoading] = useState<'first' | 'more' | null>('first');
  const [failure, setFailure] = useState<{ userId: string; offset: number; message: string } | null>(null);
  const request = useRef<AbortController | null>(null);
  const currentPage = page?.userId === userId ? page : null;
  const error = failure?.userId === userId ? failure : null;
  const items = currentPage?.items ?? [];
  const user = currentPage?.user ?? null;

  const load = useCallback(async (offset = 0) => {
    if (offset > 0 && request.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(offset === 0 ? 'first' : 'more');
    setFailure(null);
    try {
      const response = await fetchAdminAsAiUserHistory(userId, offset, controller.signal);
      if (request.current !== controller) return;
      setPage(previous => {
        const existing = offset > 0 && previous?.userId === userId ? previous.items : [];
        const knownIds = new Set(existing.map(item => item.id));
        return {
          userId,
          user: response.user,
          total: response.total,
          items: [...existing, ...response.items.filter(item => !knownIds.has(item.id))],
          nextOffset: response.has_more && response.items.length ? offset + response.items.length : null,
        };
      });
    } catch (cause) {
      if (request.current === controller) {
        setFailure({ userId, offset, message: (cause as Error).message });
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(null);
      }
    }
  }, [userId]);

  useFocusEffect(useCallback(() => {
    void load();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [load]));

  const displayName = user?.display_name || user?.email || '사용자';
  const nextOffset = currentPage?.nextOffset;
  return <View style={styles.screen}>
    <Stack.Screen options={{ title: '사용자 AI 대화', headerShown: true, headerTitleAlign: 'center' }} />
    <FlatList
      data={items}
      keyExtractor={item => item.id}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading === 'first' && items.length > 0} onRefresh={() => void load()} tintColor={theme.primary} />}
      ListHeaderComponent={<View style={styles.header}>
        <Text style={styles.title}>{displayName}</Text>
        {user?.email && user.display_name ? <Text style={styles.meta}>{user.email}</Text> : null}
        <Text style={styles.userId} selectable>{userId}</Text>
        {currentPage ? <View style={styles.countRow}><Text style={styles.countNumber}>{currentPage.total.toLocaleString('ko-KR')}</Text><Text style={styles.countText}>회의 AI 분석 기록</Text></View> : null}
        {error ? <TouchableOpacity style={styles.retry} accessibilityRole="button" onPress={() => void load(error.offset)}><Ionicons name="refresh-outline" size={18} color={theme.primary} /><Text style={styles.error}>{error.message} 다시 시도</Text></TouchableOpacity> : null}
      </View>}
      ListEmptyComponent={!loading && !error ? <Text style={styles.help}>이 사용자의 AI 분석 기록이 없습니다.</Text> : null}
      renderItem={({ item }) => {
        const input = item.input_payload || {};
        const result = item.result || {};
        const description = textValue(input.description);
        const symptoms = textList(input.symptoms);
        const clarificationAnswer = textValue(input.clarification_answer?.label);
        const submittedMedia = item.media_count || (Array.isArray(input.media) ? input.media.length : 0);
        const causes = textList(result.possible_causes);
        const followUps = textList(result.follow_up_questions);
        const answerLabel = !item.result ? '분석 결과' : result.source === 'safety_policy' ? '안전 안내' : 'AI 답변';
        return <TouchableOpacity
          style={styles.card}
          accessibilityRole="button"
          accessibilityLabel={`${new Date(item.created_at).toLocaleString('ko-KR')} 분석 전체 내용 보기`}
          onPress={() => router.push(`/admin/as-ai-history/${item.id}` as any)}
        >
          <View style={styles.cardHeader}>
            <View style={styles.cardHeaderText}>
              <Text style={styles.date}>{new Date(item.created_at).toLocaleString('ko-KR')}</Text>
              <Text style={styles.meta}>분야 {textList(input.categories) || '미선택'}{item.model ? ` · 모델 ${item.model}` : ''}</Text>
            </View>
            <Ionicons name="chevron-forward" size={20} color={theme.textMuted} />
          </View>
          <View style={styles.messageBlock}>
            <Text style={styles.userRole}>사용자 질문</Text>
            <Text style={styles.message}>{description || symptoms || (submittedMedia ? '사진·영상으로 질문했어요.' : '입력 내용 없음')}</Text>
            {description && symptoms ? <Text style={styles.context}>선택 증상 {symptoms}</Text> : null}
            {clarificationAnswer ? <Text style={styles.context}>추가 질문에 대한 답변 {clarificationAnswer}</Text> : null}
          </View>
          <View style={[styles.messageBlock, styles.aiBlock]}>
            <Text style={styles.aiRole}>{answerLabel}</Text>
            <Text style={styles.message} numberOfLines={6}>{answerFor(item)}</Text>
            {causes ? <Text style={styles.context} numberOfLines={3}>예상 원인: {causes}</Text> : null}
            {followUps ? <Text style={styles.context} numberOfLines={3}>추가 질문: {followUps}</Text> : null}
          </View>
          <View style={styles.badges}>
            <Text style={styles.badge}>{statusLabels[item.status] || item.status}</Text>
            <Text style={styles.badge}>첨부 {item.media_count}개</Text>
            <Text style={[styles.badge, item.estimate_request_id ? styles.inquiry : styles.aiOnly]}>{item.estimate_request_id ? '문의 접수' : 'AI만 사용'}</Text>
          </View>
          <Text style={styles.detailLink}>전체 답변과 첨부 보기</Text>
        </TouchableOpacity>;
      }}
      ListFooterComponent={<View style={styles.footer}>
        {(loading && items.length === 0) || loading === 'more' ? <ActivityIndicator color={theme.primary} /> : null}
        {!loading && !error && nextOffset != null ? <TouchableOpacity style={styles.more} accessibilityRole="button" onPress={() => void load(nextOffset)}><Text style={styles.moreText}>이전 기록 더 보기</Text></TouchableOpacity> : null}
      </View>}
    />
  </View>;
}

function makeStyles(theme: ReturnType<typeof useAppTheme>, bottom: number) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.background },
    content: { width: '100%', maxWidth: 900, alignSelf: 'center', padding: 16, paddingBottom: bottom + 32, flexGrow: 1 },
    header: { gap: 7, marginBottom: 16 },
    title: { color: theme.text, fontSize: 20, fontWeight: '800' },
    meta: { color: theme.textMuted, fontSize: 12, lineHeight: 18 },
    userId: { color: theme.textMuted, fontSize: 11, lineHeight: 17 },
    countRow: { flexDirection: 'row', alignItems: 'baseline', gap: 5, marginTop: 5 },
    countNumber: { color: theme.primary, fontSize: 28, fontWeight: '900' },
    countText: { color: theme.text, fontSize: 14, fontWeight: '700' },
    help: { color: theme.textMuted, fontSize: 13, lineHeight: 20 },
    retry: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
    error: { color: theme.danger, flex: 1 },
    card: { backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border, borderRadius: 12, padding: 15, marginBottom: 14, gap: 11 },
    cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    cardHeaderText: { flex: 1 },
    date: { color: theme.text, fontSize: 13, fontWeight: '700', lineHeight: 20 },
    messageBlock: { gap: 5, borderLeftWidth: 3, borderLeftColor: theme.primary, paddingLeft: 11 },
    aiBlock: { borderLeftColor: theme.primary, backgroundColor: theme.surfaceMuted, borderRadius: 8, paddingVertical: 10, paddingRight: 10 },
    userRole: { color: theme.primary, fontSize: 12, fontWeight: '800' },
    aiRole: { color: theme.primary, fontSize: 12, fontWeight: '800' },
    message: { color: theme.text, fontSize: 14, lineHeight: 22 },
    context: { color: theme.textMuted, fontSize: 12, lineHeight: 19 },
    badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    badge: { color: theme.text, backgroundColor: theme.surfaceMuted, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 999, fontSize: 11, fontWeight: '700' },
    inquiry: { color: theme.successText, backgroundColor: theme.successBg },
    aiOnly: { color: theme.warningText, backgroundColor: theme.warningBg },
    detailLink: { color: theme.primary, fontSize: 13, fontWeight: '800', textAlign: 'right' },
    footer: { gap: 12, paddingVertical: 10 },
    more: { backgroundColor: theme.primary, minHeight: 46, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
    moreText: { color: theme.primaryText, fontWeight: '800' },
  });
}

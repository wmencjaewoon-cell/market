import Ionicons from '@expo/vector-icons/Ionicons';
import { router, Stack, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../../hooks/use-app-theme';
import { fetchAdminAsAiUsers, type AdminAsAiUserSort, type AdminAsAiUserSummary } from '../../../lib/adminAsAiHistory';

const sortOptions: { key: AdminAsAiUserSort; label: string }[] = [
  { key: 'most_used', label: '많은 순' },
  { key: 'least_used', label: '적은 순' },
];

type AccountPage = {
  queryKey: string;
  users: AdminAsAiUserSummary[];
  nextOffset: number | null;
};

function userLabel(item: AdminAsAiUserSummary) {
  return item.user?.display_name || item.user?.email || '이름 없는 사용자';
}

export default function AdminAsAiHistoryScreen() {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(theme, insets.bottom), [theme, insets.bottom]);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<AdminAsAiUserSort>('most_used');
  const [page, setPage] = useState<AccountPage | null>(null);
  const [loading, setLoading] = useState<'first' | 'more' | null>('first');
  const [failure, setFailure] = useState<{ queryKey: string; offset: number; message: string } | null>(null);
  const request = useRef<AbortController | null>(null);
  const searchTerm = search.trim();
  const queryKey = JSON.stringify([searchTerm, sort]);
  const currentPage = page?.queryKey === queryKey ? page : null;
  const error = failure?.queryKey === queryKey ? failure : null;
  const users = currentPage?.users ?? [];

  const load = useCallback(async (offset = 0) => {
    if (offset > 0 && request.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(offset === 0 ? 'first' : 'more');
    setFailure(null);
    try {
      const result = await fetchAdminAsAiUsers({ search: searchTerm, sort, offset, signal: controller.signal });
      if (request.current !== controller) return;
      setPage(previous => {
        const existing = offset > 0 && previous?.queryKey === queryKey ? previous.users : [];
        const knownIds = new Set(existing.map(user => user.user_id));
        return {
          queryKey,
          users: [...existing, ...result.users.filter(user => !knownIds.has(user.user_id))],
          nextOffset: result.has_more && result.users.length ? offset + result.users.length : null,
        };
      });
    } catch (cause) {
      if (request.current === controller) {
        setFailure({ queryKey, offset, message: (cause as Error).message });
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(null);
      }
    }
  }, [queryKey, searchTerm, sort]);

  useFocusEffect(useCallback(() => {
    setLoading('first');
    setFailure(null);
    const timer = setTimeout(() => void load(), searchTerm ? 250 : 0);
    return () => {
      clearTimeout(timer);
      request.current?.abort();
      request.current = null;
    };
  }, [load, searchTerm]));

  const loadMore = () => {
    if (loading || error || currentPage?.nextOffset == null) return;
    void load(currentPage.nextOffset);
  };

  return <View style={styles.screen}>
    <Stack.Screen options={{ title: 'AI 사용내역', headerShown: true, headerTitleAlign: 'center' }} />
    <FlatList
      data={users}
      keyExtractor={item => item.user_id}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.content}
      onEndReached={loadMore}
      onEndReachedThreshold={0.35}
      refreshControl={<RefreshControl refreshing={loading === 'first' && users.length > 0} onRefresh={() => void load()} tintColor={theme.primary} />}
      ListHeaderComponent={<View style={styles.header}>
        <Text style={styles.title}>전체 사용자 AI 분석 기록</Text>
        <View style={styles.searchField}>
          <Ionicons name="search-outline" size={20} color={theme.textMuted} />
          <TextInput
            style={styles.searchInput}
            value={search}
            onChangeText={setSearch}
            placeholder="사용자 ID, 닉네임 또는 이메일"
            placeholderTextColor={theme.textMuted}
            accessibilityLabel="사용자 ID, 닉네임 또는 이메일 검색"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            maxLength={120}
          />
          {search ? <TouchableOpacity
            style={styles.clearSearch}
            accessibilityRole="button"
            accessibilityLabel="검색어 지우기"
            onPress={() => setSearch('')}
          ><Ionicons name="close-circle" size={20} color={theme.textMuted} /></TouchableOpacity> : null}
        </View>
        <View style={styles.sortRow}>
          <Text style={styles.meta}>사용 횟수</Text>
          {sortOptions.map(option => <TouchableOpacity
            key={option.key}
            style={[styles.sortButton, sort === option.key && styles.sortButtonActive]}
            accessibilityRole="button"
            accessibilityLabel={`사용 횟수 ${option.label}`}
            accessibilityState={{ selected: sort === option.key }}
            onPress={() => setSort(option.key)}
          ><Text style={[styles.sortText, sort === option.key && styles.sortTextActive]}>{option.label}</Text></TouchableOpacity>)}
        </View>
        {error ? <View style={styles.errorBox}>
          <Text style={styles.error} accessibilityRole="alert">{error.message}</Text>
          <TouchableOpacity style={styles.retry} accessibilityRole="button" onPress={() => void load(error.offset)}>
            <Ionicons name="refresh-outline" size={18} color={theme.primary} />
            <Text style={styles.sortText}>다시 시도</Text>
          </TouchableOpacity>
        </View> : null}
      </View>}
      ListEmptyComponent={currentPage && !loading && !error
        ? <Text style={styles.help}>{searchTerm ? '검색 조건에 맞는 계정이 없습니다.' : 'AI 분석을 사용한 계정이 없습니다.'}</Text>
        : null}
      renderItem={({ item }) => <TouchableOpacity
        style={styles.card}
        accessibilityRole="button"
        accessibilityLabel={`${userLabel(item)} AI 분석 ${item.analysis_count}회 상세 보기`}
        onPress={() => router.push(`/admin/as-ai-history/user/${item.user_id}` as any)}
      >
        <View style={styles.row}>
          <View style={styles.userInfo}>
            <Text style={styles.cardTitle} numberOfLines={1}>{userLabel(item)}</Text>
            {item.user?.email && item.user.display_name ? <Text style={styles.meta}>{item.user.email}</Text> : null}
          </View>
          <View style={styles.total}><Text style={styles.totalNumber}>{item.analysis_count.toLocaleString('ko-KR')}</Text><Text style={styles.totalLabel}>회</Text></View>
          <Ionicons name="chevron-forward" size={20} color={theme.textMuted} />
        </View>
        <Text style={styles.userId} selectable>{item.user_id}</Text>
        <View style={styles.badges}>
          <Text style={styles.badge}>완료 {item.completed_count}</Text>
          <Text style={styles.badge}>실패 {item.failed_count}</Text>
          <Text style={[styles.badge, styles.inquiry]}>문의 연결 {item.inquiry_count}</Text>
          <Text style={[styles.badge, styles.aiOnly]}>AI만 사용 {Math.max(0, item.analysis_count - item.inquiry_count)}</Text>
        </View>
        <Text style={styles.meta}>최근 사용: {new Date(item.latest_at).toLocaleString('ko-KR')}</Text>
      </TouchableOpacity>}
      ListFooterComponent={<View style={styles.footer}>
        {(loading && users.length === 0) || loading === 'more' ? <ActivityIndicator color={theme.primary} /> : null}
        {!loading && !error && currentPage?.nextOffset != null ? <TouchableOpacity style={styles.more} accessibilityRole="button" onPress={loadMore}><Text style={styles.moreText}>사용자 더 보기</Text></TouchableOpacity> : null}
      </View>}
    />
  </View>;
}

function makeStyles(theme: ReturnType<typeof useAppTheme>, bottom: number) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.background },
    content: { width: '100%', maxWidth: 900, alignSelf: 'center', padding: 16, paddingBottom: bottom + 32, flexGrow: 1 },
    header: { gap: 10, marginBottom: 14 },
    title: { color: theme.text, fontSize: 20, fontWeight: '800' },
    help: { color: theme.textMuted, fontSize: 13, lineHeight: 20 },
    searchField: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 4, borderWidth: 1, borderColor: theme.border, borderRadius: 10, backgroundColor: theme.input },
    searchInput: { flex: 1, minHeight: 46, paddingVertical: 8, color: theme.text, fontSize: 15 },
    clearSearch: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    sortRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
    sortButton: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderColor: theme.border, borderRadius: 10, paddingHorizontal: 12, backgroundColor: theme.surface },
    sortButtonActive: { backgroundColor: theme.primary, borderColor: theme.primary },
    sortText: { color: theme.text, fontSize: 13, fontWeight: '700' },
    sortTextActive: { color: theme.primaryText },
    errorBox: { gap: 3 },
    retry: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 8, minHeight: 44 },
    error: { color: theme.danger, fontSize: 13, lineHeight: 20 },
    card: { backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border, borderRadius: 12, padding: 15, marginBottom: 12, gap: 9 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    userInfo: { flex: 1, gap: 3 },
    cardTitle: { color: theme.text, fontSize: 16, fontWeight: '800' },
    meta: { color: theme.textMuted, fontSize: 12, lineHeight: 18 },
    userId: { color: theme.textMuted, fontSize: 11, lineHeight: 17 },
    total: { flexDirection: 'row', alignItems: 'baseline', gap: 2 },
    totalNumber: { color: theme.primary, fontSize: 24, fontWeight: '900' },
    totalLabel: { color: theme.primary, fontSize: 13, fontWeight: '700' },
    badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    badge: { color: theme.text, backgroundColor: theme.surfaceMuted, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 999, fontSize: 11, fontWeight: '700' },
    inquiry: { color: theme.successText, backgroundColor: theme.successBg },
    aiOnly: { color: theme.warningText, backgroundColor: theme.warningBg },
    footer: { gap: 12, paddingVertical: 10 },
    more: { backgroundColor: theme.primary, minHeight: 46, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
    moreText: { color: theme.primaryText, fontWeight: '800' },
  });
}

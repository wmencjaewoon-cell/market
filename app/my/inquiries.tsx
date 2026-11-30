// 신청자 본인의 문의 원본을 조회한다. 업체용 견적서와 내부 상담 메모는 포함하지 않는다.
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Platform,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../../contexts/AuthContext';
import VideoAttachment from '../../components/VideoAttachment';
import InquiryAsAnalysis from '../../components/InquiryAsAnalysis';
import { type AppPalette } from '../../contexts/theme';
import { useAppTheme } from '../../hooks/use-app-theme';
import { isVideoAttachment } from '../../lib/mediaAttachments';
import { supabase } from '../../lib/supabase';

const PAGE_SIZE = 20;

type Inquiry = {
  id: number;
  title: string;
  category: string;
  description: string;
  region: string | null;
  address: string | null;
  applicant_name: string | null;
  applicant_phone: string | null;
  desired_date: string | null;
  preferred_contact: string | null;
  budget: string | null;
  status: string | null;
  created_at: string;
  updated_at: string | null;
  estimate_request_store_statuses: { status: string | null }[];
  estimate_quotes: { id: number }[];
  estimate_request_images: {
    id: number;
    image_path: string;
    sort_order: number | null;
  }[];
};

type InquiryDraft = Pick<
  Inquiry,
  | 'title'
  | 'category'
  | 'description'
  | 'region'
  | 'address'
  | 'applicant_name'
  | 'applicant_phone'
  | 'desired_date'
  | 'preferred_contact'
  | 'budget'
>;

type LoadMode = 'initial' | 'refresh' | 'more';

function InquiryImage({ path }: { path: string }) {
  const theme = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [failed, setFailed] = useState(false);
  const url = supabase.storage.from('estimate-images').getPublicUrl(path).data.publicUrl;

  if (isVideoAttachment(path)) return <VideoAttachment uri={url} name="문의 첨부영상" />;

  if (failed) {
    return (
      <TouchableOpacity
        style={styles.imageError}
        accessibilityRole="button"
        accessibilityLabel="첨부사진 다시 불러오기"
        onPress={() => setFailed(false)}
      >
        <Ionicons name="refresh-outline" size={22} color={theme.textMuted} />
        <Text style={styles.muted}>사진 다시 불러오기</Text>
      </TouchableOpacity>
    );
  }

  return (
    <Image
      source={{ uri: url }}
      style={styles.image}
      resizeMode="contain"
      accessibilityLabel="문의 첨부사진"
      onError={() => setFailed(true)}
    />
  );
}

async function confirmAction(title: string, message: string, confirmText: string) {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    return window.confirm(`${title}\n\n${message}`);
  }

  return new Promise<boolean>((resolve) => {
    Alert.alert(title, message, [
      { text: '취소', style: 'cancel', onPress: () => resolve(false) },
      { text: confirmText, style: 'destructive', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

function canEditInquiry(item: Inquiry) {
  const storeStatuses = item.estimate_request_store_statuses ?? [];
  const storeStarted = storeStatuses.some((row) => row.status && row.status !== 'new');
  return (!item.status || item.status === 'open') && !storeStarted && (item.estimate_quotes?.length ?? 0) === 0;
}

export default function MyInquiriesScreen() {
  const { user } = useAuth();
  const userId = user?.id;
  const theme = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const insets = useSafeAreaInsets();
  const [result, setResult] = useState<{ userId: string; items: Inquiry[] } | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [loadMode, setLoadMode] = useState<LoadMode | null>('initial');
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<InquiryDraft | null>(null);
  const [savingId, setSavingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const nextOffset = useRef(0);
  const loadingRef = useRef(false);
  const loadVersion = useRef(0);
  const items = result?.userId === userId ? result?.items ?? [] : [];

  const loadInquiries = useCallback(async (mode: LoadMode) => {
    if (!userId || (loadingRef.current && mode !== 'initial')) return;

    const version = ++loadVersion.current;
    const offset = mode === 'more' ? nextOffset.current : 0;
    loadingRef.current = true;
    setLoadMode(mode);
    setError('');
    if (mode === 'initial') {
      setResult(null);
      setExpandedId(null);
      setHasMore(false);
    }

    try {
      const { data, error: queryError } = await supabase
        .from('estimate_requests')
        .select(`
          id, title, category, description, region, address,
          applicant_name, applicant_phone, desired_date, preferred_contact,
          budget, status, created_at, updated_at,
          estimate_request_store_statuses (status),
          estimate_quotes (id),
          estimate_request_images (id, image_path, sort_order)
        `)
        .eq('user_id', userId)
        .or('status.is.null,status.neq.hidden')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + PAGE_SIZE);

      if (queryError) throw queryError;
      // 1건을 더 조회해 다음 페이지 유무를 판단한다. 계정 변경/화면 이탈 후의 응답은 무시한다.
      if (version !== loadVersion.current) return;
      const rows = (data ?? []) as Inquiry[];
      const page = rows.slice(0, PAGE_SIZE).map((item) => ({
        ...item,
        estimate_request_images: [...(item.estimate_request_images ?? [])]
          .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)),
      }));
      setResult((previous) => {
        const previousItems = mode === 'more' && previous?.userId === userId
          ? previous.items
          : [];
        const previousIds = new Set(previousItems.map((item) => item.id));
        return {
          userId,
          items: [...previousItems, ...page.filter((item) => !previousIds.has(item.id))],
        };
      });
      nextOffset.current = offset + page.length;
      setHasMore(rows.length > PAGE_SIZE);
    } catch {
      if (version === loadVersion.current) {
        setError('문의 내역을 불러오지 못했습니다. 다시 시도해 주세요.');
      }
    } finally {
      if (version === loadVersion.current) {
        loadingRef.current = false;
        setLoadMode(null);
      }
    }
  }, [userId]);

  useFocusEffect(useCallback(() => {
    if (userId) {
      void loadInquiries('initial');
    } else {
      setResult(null);
      setLoadMode(null);
      setError('');
    }

    return () => {
      loadVersion.current += 1;
      loadingRef.current = false;
    };
  }, [loadInquiries, userId]));

  const beginEdit = (item: Inquiry) => {
    setEditingId(item.id);
    setEditDraft({
      title: item.title || '',
      category: item.category || '',
      description: item.description || '',
      region: item.region || '',
      address: item.address || '',
      applicant_name: item.applicant_name || '',
      applicant_phone: item.applicant_phone || '',
      desired_date: item.desired_date || '',
      preferred_contact: item.preferred_contact || '',
      budget: item.budget || '',
    });
  };

  const updateDraft = (key: keyof InquiryDraft, value: string) => {
    setEditDraft((previous) => previous ? { ...previous, [key]: value } : previous);
  };

  const saveInquiry = async (item: Inquiry) => {
    if (!editDraft || savingId === item.id) return;
    if (!editDraft.title.trim() || !editDraft.category.trim() || !editDraft.description.trim()) {
      Alert.alert('문의 수정', '제목, 분야, 문의 내용을 입력해 주세요.');
      return;
    }
    if (editDraft.desired_date?.trim() && !/^\d{4}-\d{2}-\d{2}$/.test(editDraft.desired_date.trim())) {
      Alert.alert('문의 수정', '희망 일정을 YYYY-MM-DD 형식으로 입력해 주세요.');
      return;
    }

    setSavingId(item.id);
    const { error: updateError } = await supabase.rpc('update_my_inquiry', {
      p_request_id: item.id,
      p_title: editDraft.title.trim(),
      p_category: editDraft.category.trim(),
      p_description: editDraft.description.trim(),
      p_region: editDraft.region?.trim() || null,
      p_address: editDraft.address?.trim() || null,
      p_applicant_name: editDraft.applicant_name?.trim() || null,
      p_applicant_phone: editDraft.applicant_phone?.trim() || null,
      p_desired_date: editDraft.desired_date?.trim() || null,
      p_preferred_contact: editDraft.preferred_contact?.trim() || null,
      p_budget: editDraft.budget?.trim() || null,
    });
    setSavingId(null);

    if (updateError) {
      Alert.alert('수정 실패', updateError.message.includes('schema cache')
        ? '최신 Supabase 마이그레이션을 먼저 적용해 주세요.'
        : updateError.message);
      return;
    }

    setEditingId(null);
    setEditDraft(null);
    await loadInquiries('refresh');
  };

  const deleteInquiry = async (item: Inquiry) => {
    if (deletingId === item.id) return;
    const confirmed = await confirmAction(
      '문의 삭제',
      '이 문의를 삭제하면 내 문의 내역과 가게 문의 목록에서 보이지 않습니다.',
      '삭제'
    );
    if (!confirmed) return;

    setDeletingId(item.id);
    const { error: deleteError } = await supabase.rpc('delete_my_inquiry', {
      p_request_id: item.id,
    });
    setDeletingId(null);

    if (deleteError) {
      Alert.alert('삭제 실패', deleteError.message.includes('schema cache')
        ? '최신 Supabase 마이그레이션을 먼저 적용해 주세요.'
        : deleteError.message);
      return;
    }

    setResult((previous) => {
      if (!previous || previous.userId !== userId) return previous;
      return { ...previous, items: previous.items.filter((row) => row.id !== item.id) };
    });
    if (expandedId === item.id) setExpandedId(null);
    if (editingId === item.id) {
      setEditingId(null);
      setEditDraft(null);
    }
  };

  if (!userId) {
    return (
      <View style={styles.center}>
        <Ionicons name="lock-closed-outline" size={34} color={theme.textMuted} />
        <Text style={styles.stateTitle}>로그인 후 문의 내역을 볼 수 있어요</Text>
        <TouchableOpacity
          style={styles.primaryButton}
          accessibilityRole="button"
          onPress={() => router.push('/login?redirect=/my/inquiries' as any)}
        >
          <Text style={styles.primaryButtonText}>로그인</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (loadMode === 'initial') {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={theme.primary} />
        <Text style={styles.muted}>문의 내역을 불러오는 중...</Text>
      </View>
    );
  }

  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 24 }]}
      data={items}
      keyExtractor={(item) => String(item.id)}
      extraData={[expandedId, editingId, editDraft, savingId, deletingId]}
      refreshControl={
        <RefreshControl
          refreshing={loadMode === 'refresh'}
          onRefresh={() => void loadInquiries('refresh')}
          tintColor={theme.primary}
          colors={[theme.primary]}
        />
      }
      ListHeaderComponent={error ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity
            style={styles.textButton}
            accessibilityRole="button"
            disabled={loadMode !== null}
            onPress={() => void loadInquiries('refresh')}
          >
            <Ionicons name="refresh-outline" size={18} color={theme.primary} />
            <Text style={styles.buttonText}>다시 시도</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      ListEmptyComponent={!error ? (
        <View style={styles.empty}>
          <Ionicons name="document-text-outline" size={38} color={theme.textMuted} />
          <Text style={styles.stateTitle}>아직 남긴 문의가 없어요</Text>
          <TouchableOpacity
            style={styles.primaryButton}
            accessibilityRole="button"
            onPress={() => router.push('/estimate/create' as any)}
          >
            <Ionicons name="create-outline" size={19} color={theme.primaryText} />
            <Text style={styles.primaryButtonText}>문의하기</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      renderItem={({ item }) => {
        const expanded = expandedId === item.id;
        const editable = canEditInquiry(item);
        const editing = editingId === item.id && editDraft;
        const fields = [
          ['신청자', item.applicant_name],
          ['전화번호', item.applicant_phone],
          ['연락 방법', item.preferred_contact],
          ['지역', item.region],
          ['주소', item.address],
          ['희망 일정', item.desired_date],
          ['희망 예산', item.budget],
        ];

        return (
          <View style={styles.inquiry}>
            <TouchableOpacity
              style={styles.inquiryHeader}
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => setExpandedId(expanded ? null : item.id)}
            >
              <View style={styles.summary}>
                <Text style={styles.muted}>
                  {new Date(item.created_at).toLocaleDateString('ko-KR')}
                </Text>
                <Text style={styles.inquiryTitle} numberOfLines={expanded ? undefined : 2}>
                  {item.title}
                </Text>
                <Text style={styles.muted} numberOfLines={expanded ? undefined : 2}>
                  {[item.category, item.region].filter(Boolean).join(' · ')}
                </Text>
              </View>
              <Ionicons
                name={expanded ? 'chevron-up' : 'chevron-down'}
                size={20}
                color={theme.textMuted}
              />
            </TouchableOpacity>

            {expanded ? (
              <View style={styles.details}>
                {editing ? (
                  <View style={styles.editBox}>
                    <Text style={styles.sectionTitle}>문의 수정</Text>
                    <Text style={styles.inputLabel}>제목</Text>
                    <TextInput
                      style={styles.input}
                      value={editDraft.title}
                      onChangeText={(value) => updateDraft('title', value)}
                      placeholder="문의 제목"
                    />
                    <Text style={styles.inputLabel}>분야</Text>
                    <TextInput
                      style={styles.input}
                      value={editDraft.category}
                      onChangeText={(value) => updateDraft('category', value)}
                      placeholder="예: 누수/배관"
                    />
                    <Text style={styles.inputLabel}>문의 내용</Text>
                    <TextInput
                      style={[styles.input, styles.textarea]}
                      value={editDraft.description}
                      onChangeText={(value) => updateDraft('description', value)}
                      placeholder="상세 내용"
                      multiline
                      textAlignVertical="top"
                    />
                    {([
                      ['applicant_name', '신청자', '신청자 이름'],
                      ['applicant_phone', '전화번호', '연락 가능한 전화번호'],
                      ['preferred_contact', '연락 방법', '예: 앱 채팅'],
                      ['region', '지역', '예: 서울 강남구'],
                      ['address', '주소', '상세 주소'],
                      ['desired_date', '희망 일정', 'YYYY-MM-DD'],
                      ['budget', '희망 예산', '예: 50만원 이하'],
                    ] as [keyof InquiryDraft, string, string][]).map(([key, label, placeholder]) => (
                      <View key={key}>
                        <Text style={styles.inputLabel}>{label}</Text>
                        <TextInput
                          style={styles.input}
                          value={(editDraft[key] as string | null) || ''}
                          onChangeText={(value) => updateDraft(key, value)}
                          placeholder={placeholder}
                          autoCapitalize="none"
                        />
                      </View>
                    ))}
                    <View style={styles.actionRow}>
                      <TouchableOpacity
                        style={styles.secondaryButton}
                        onPress={() => { setEditingId(null); setEditDraft(null); }}
                        disabled={savingId === item.id}
                      >
                        <Text style={styles.secondaryButtonText}>취소</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.saveButton}
                        onPress={() => void saveInquiry(item)}
                        disabled={savingId === item.id}
                      >
                        {savingId === item.id
                          ? <ActivityIndicator size="small" color={theme.primaryText} />
                          : <Ionicons name="save-outline" size={18} color={theme.primaryText} />}
                        <Text style={styles.primaryButtonText}>
                          {savingId === item.id ? '저장 중...' : '저장'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : (
                  <>
                    <Text style={styles.sectionTitle}>문의 내용</Text>
                    <Text style={styles.description} selectable>{item.description}</Text>
                    <InquiryAsAnalysis requestId={item.id} />
                    {fields.filter(([, value]) => value).map(([label, value]) => (
                      <View key={label} style={styles.fieldRow}>
                        <Text style={styles.fieldLabel}>{label}</Text>
                        <Text style={styles.fieldValue} selectable>{value}</Text>
                      </View>
                    ))}
                    {item.estimate_request_images.length > 0 ? (
                      <View style={styles.photos}>
                        <Text style={styles.sectionTitle}>첨부 사진·영상</Text>
                        {item.estimate_request_images.map((photo) => (
                          <InquiryImage key={photo.id} path={photo.image_path} />
                        ))}
                      </View>
                    ) : null}
                    {editable ? (
                      <View style={styles.actionRow}>
                        <TouchableOpacity style={styles.editButton} onPress={() => beginEdit(item)}>
                          <Ionicons name="create-outline" size={18} color={theme.primary} />
                          <Text style={styles.buttonText}>수정</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.deleteButton}
                          onPress={() => void deleteInquiry(item)}
                          disabled={deletingId === item.id}
                        >
                          {deletingId === item.id
                            ? <ActivityIndicator size="small" color={theme.danger} />
                            : <Ionicons name="trash-outline" size={18} color={theme.danger} />}
                          <Text style={styles.deleteButtonText}>
                            {deletingId === item.id ? '삭제 중...' : '삭제'}
                          </Text>
                        </TouchableOpacity>
                      </View>
                    ) : (
                      <View style={styles.lockedNotice}>
                        <Ionicons name="lock-closed-outline" size={17} color={theme.textMuted} />
                        <Text style={[styles.muted, styles.lockedNoticeText]}>
                          가게에서 처리를 시작한 문의는 상담 기록 보호를 위해 수정·삭제할 수 없어요.
                        </Text>
                      </View>
                    )}
                  </>
                )}
              </View>
            ) : null}
          </View>
        );
      }}
      ListFooterComponent={hasMore ? (
        <TouchableOpacity
          style={styles.moreButton}
          accessibilityRole="button"
          disabled={loadMode !== null}
          onPress={() => void loadInquiries('more')}
        >
          {loadMode === 'more'
            ? <ActivityIndicator color={theme.primary} />
            : <Ionicons name="chevron-down" size={20} color={theme.primary} />}
          <Text style={styles.buttonText}>이전 문의 더 보기</Text>
        </TouchableOpacity>
      ) : null}
    />
  );
}

function createStyles(theme: AppPalette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.background },
    list: { flexGrow: 1, paddingHorizontal: 20 },
    center: {
      flex: 1, padding: 24, gap: 16, alignItems: 'center',
      justifyContent: 'center', backgroundColor: theme.background,
    },
    empty: { flex: 1, paddingVertical: 64, gap: 16, alignItems: 'center' },
    stateTitle: { color: theme.text, fontSize: 16, fontWeight: '700', textAlign: 'center' },
    muted: { color: theme.textMuted, fontSize: 13, lineHeight: 20 },
    primaryButton: {
      minHeight: 46, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 8,
      backgroundColor: theme.primary, flexDirection: 'row',
      alignItems: 'center', justifyContent: 'center', gap: 8,
    },
    primaryButtonText: { color: theme.primaryText, fontSize: 15, fontWeight: '700' },
    inquiry: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border },
    inquiryHeader: { paddingVertical: 20, flexDirection: 'row', alignItems: 'center', gap: 14 },
    summary: { flex: 1, minWidth: 0, gap: 5 },
    inquiryTitle: { color: theme.text, fontSize: 17, fontWeight: '700', lineHeight: 24 },
    details: { paddingBottom: 24, gap: 12 },
    sectionTitle: { color: theme.text, fontSize: 14, fontWeight: '700' },
    description: { color: theme.text, fontSize: 15, lineHeight: 24, marginBottom: 8 },
    fieldRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
    fieldLabel: { width: 76, color: theme.textMuted, fontSize: 13, lineHeight: 21 },
    fieldValue: { flex: 1, color: theme.text, fontSize: 14, lineHeight: 21 },
    editBox: {
      gap: 8, padding: 14, borderRadius: 10, backgroundColor: theme.surfaceSoft,
      borderWidth: 1, borderColor: theme.border,
    },
    inputLabel: { color: theme.textMuted, fontSize: 12, fontWeight: '700', marginTop: 4 },
    input: {
      minHeight: 44, borderWidth: 1, borderColor: theme.border, borderRadius: 8,
      backgroundColor: theme.surface, color: theme.text, paddingHorizontal: 12,
      paddingVertical: 10, fontSize: 14,
    },
    textarea: { minHeight: 120, lineHeight: 21 },
    actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 10 },
    editButton: {
      minHeight: 44, flexGrow: 1, flexBasis: 120, borderWidth: 1, borderColor: theme.primary,
      borderRadius: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7,
    },
    deleteButton: {
      minHeight: 44, flexGrow: 1, flexBasis: 120, borderWidth: 1, borderColor: theme.danger,
      borderRadius: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7,
    },
    deleteButtonText: { color: theme.danger, fontSize: 14, fontWeight: '700' },
    secondaryButton: {
      minHeight: 44, flexGrow: 1, borderWidth: 1, borderColor: theme.border, borderRadius: 8,
      alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16,
    },
    secondaryButtonText: { color: theme.text, fontSize: 14, fontWeight: '700' },
    saveButton: {
      minHeight: 44, flexGrow: 1, borderRadius: 8, backgroundColor: theme.primary,
      flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingHorizontal: 16,
    },
    lockedNotice: {
      flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: 8,
      padding: 12, borderRadius: 8, backgroundColor: theme.surfaceSoft,
    },
    lockedNoticeText: { flex: 1 },
    photos: { marginTop: 8, gap: 12 },
    image: { width: '100%', aspectRatio: 4 / 3, backgroundColor: theme.surfaceMuted, borderRadius: 8 },
    imageError: {
      minHeight: 120, backgroundColor: theme.surfaceMuted,
      alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 8,
    },
    errorBox: { paddingVertical: 20, gap: 8 },
    errorText: { color: theme.danger, fontSize: 14, lineHeight: 22 },
    textButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 },
    buttonText: { color: theme.primary, fontSize: 14, fontWeight: '700' },
    moreButton: {
      minHeight: 52, marginTop: 12, padding: 12,
      flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    },
  });
}

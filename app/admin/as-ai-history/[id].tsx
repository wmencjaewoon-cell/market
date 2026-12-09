import Ionicons from '@expo/vector-icons/Ionicons';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ActivityIndicator, Alert, Image, Modal, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import VideoAttachment from '../../../components/VideoAttachment';
import { useAppTheme } from '../../../hooks/use-app-theme';
import { deleteAdminAsAiAnalysis, fetchAdminAsAiDetail, fetchAdminAsAiMediaUrl, type AdminAsAiDetail } from '../../../lib/adminAsAiHistory';

const resultFields = [
  'issue_area', 'problem_summary', 'observations', 'possible_causes', 'risk_level', 'recommended_action',
  'repairability', 'reason', 'follow_up_questions', 'clarification', 'limitations', 'tools', 'parts', 'repair_steps',
  'stop_conditions', 'procedure_source', 'safety_warning',
] as const;
const labels: Record<string, string> = {
  issue_area: '문제 영역', problem_summary: '문제 요약', observations: '관찰 내용', possible_causes: '가능한 원인',
  risk_level: '위험 수준', recommended_action: '권장 조치', repairability: '수리 가능성', reason: '판단 이유',
  follow_up_questions: '추가로 확인할 내용', clarification: '추가 질문', limitations: '분석 한계',
  tools: '준비 도구', parts: '필요 부품', repair_steps: '수리 절차',
  stop_conditions: '중단 조건', procedure_source: '절차 출처', safety_warning: '안전 경고',
};

function renderValue(value: any): string[] {
  if (value == null || value === '') return ['-'];
  if (Array.isArray(value)) return value.length ? value.map(item => typeof item === 'string' ? item : JSON.stringify(item)) : ['-'];
  if (typeof value === 'object') return [JSON.stringify(value, null, 2)];
  return [String(value)];
}

function Section({ title, children, styles }: { title: string; children: ReactNode; styles: ReturnType<typeof makeStyles> }) {
  return <View style={styles.section}><Text style={styles.sectionTitle}>{title}</Text>{children}</View>;
}

function Field({ label, value, styles }: { label: string; value: any; styles: ReturnType<typeof makeStyles> }) {
  const values = renderValue(value);
  return <View style={styles.field}><Text style={styles.label}>{label}</Text>{values.map((item, index) => <Text key={`${index}-${item}`} style={styles.value}>{values.length > 1 ? `• ${item}` : item}</Text>)}</View>;
}

async function confirmDelete(message: string) {
  if (Platform.OS === 'web' && typeof window !== 'undefined') return window.confirm(`AI 사용내역 삭제\n${message}`);
  return new Promise<boolean>(resolve => Alert.alert('AI 사용내역 삭제', message, [
    { text: '취소', style: 'cancel', onPress: () => resolve(false) },
    { text: '삭제', style: 'destructive', onPress: () => resolve(true) },
  ]));
}

export default function AdminAsAiDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const theme = useAppTheme(); const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(theme, insets.bottom), [theme, insets.bottom]);
  const [detail, setDetail] = useState<AdminAsAiDetail | null>(null);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true); setError(''); setUrls({});
    try {
      const response = await fetchAdminAsAiDetail(id);
      setDetail(response.detail);
      const results = await Promise.allSettled(response.detail.media.map(async media => ({
        path: media.path, response: await fetchAdminAsAiMediaUrl(id, media.path),
      })));
      setUrls(Object.fromEntries(results.flatMap(item => item.status === 'fulfilled' ? [[item.value.path, item.value.response.signed_url]] : [])));
    } catch (cause) { setError((cause as Error).message); setDetail(null); }
    finally { setLoading(false); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  const removeAnalysis = async () => {
    if (!detail || deleting) return;
    const linkedText = detail.estimate_request_id
      ? 'AI 분석과 원본 사진·영상만 삭제됩니다. 연결된 문의는 유지되지만 AI 연결 정보는 제거됩니다.'
      : 'AI 분석과 원본 사진·영상이 영구 삭제됩니다.';
    if (!await confirmDelete(linkedText)) return;
    setDeleting(true); setError('');
    try {
      await deleteAdminAsAiAnalysis(detail.id);
      if (Platform.OS === 'web' && typeof window !== 'undefined') window.alert('AI 사용내역을 삭제했습니다.');
      else Alert.alert('삭제 완료', 'AI 사용내역을 삭제했습니다.');
      router.replace('/admin/as-ai-history' as any);
    } catch (cause) { setError((cause as Error).message); setDeleting(false); }
  };

  if (loading) return <View style={styles.center}><Stack.Screen options={{ title: 'AI 분석 상세', headerShown: true }} /><ActivityIndicator color={theme.primary} /><Text style={styles.muted}>관리자 권한과 분석 기록을 확인하는 중...</Text></View>;
  if (!detail) return <View style={styles.center}><Stack.Screen options={{ title: 'AI 분석 상세', headerShown: true }} /><Text style={styles.error}>{error || '분석을 찾을 수 없습니다.'}</Text><TouchableOpacity style={styles.button} onPress={() => void load()}><Text style={styles.buttonText}>다시 시도</Text></TouchableOpacity></View>;

  const input = detail.input_payload || {}; const result = detail.result || {};
  const extraResultFields = Object.keys(result).filter(key => !resultFields.includes(key as typeof resultFields[number]));
  const request = detail.estimate_request;
  const userText = detail.user?.display_name || detail.user?.email || detail.user_id;
  const home = detail.home;
  return <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
    <Stack.Screen options={{ title: 'AI 분석 상세', headerShown: true, headerTitleAlign: 'center' }} />
    <Section title="기본 정보" styles={styles}>
      <Field label="분석 ID" value={detail.id} styles={styles} /><Field label="사용자" value={`${userText} (${detail.user_id})`} styles={styles} />
      <Field label="분석 날짜" value={new Date(detail.created_at).toLocaleString('ko-KR')} styles={styles} /><Field label="상태" value={detail.status} styles={styles} />
      <Field label="사용 모델" value={detail.model} styles={styles} />{detail.error_message ? <Field label="실패 사유" value={detail.error_message} styles={styles} /> : null}
    </Section>
    <Section title="사용자 질문" styles={styles}>
      <Field label="질문 내용" value={input.description} styles={styles} />
      <Field label="선택한 분야" value={input.categories} styles={styles} /><Field label="선택한 증상" value={input.symptoms} styles={styles} />
      <Field label="안전 확인 응답" value={input.safety_answer} styles={styles} /><Field label="위험 요소" value={input.hazards} styles={styles} />
      {input.clarification_answer ? <>
        <Field label="추가 질문" value={input.clarification_answer.question} styles={styles} />
        <Field label="사용자가 선택한 답변" value={input.clarification_answer.label} styles={styles} />
      </> : null}
      {input.home_id ? <View style={styles.privateBox}><Text style={styles.privateTitle}>선택한 집 · 상세에서만 표시</Text>{home ? <>
        <Field label="집 이름" value={home.name} styles={styles} /><Field label="주소" value={[home.road_address || home.jibun_address, home.detail_address].filter(Boolean).join(' ')} styles={styles} />
        <Field label="건물 정보" value={[home.building_name, home.building_type, home.area_pyeong ? `${home.area_pyeong}평` : null, home.building_year ? `${home.building_year}년` : null].filter(Boolean).join(' · ')} styles={styles} />
      </> : <Text style={styles.muted}>삭제되었거나 확인할 수 없는 집입니다. ({input.home_id})</Text>}</View> : <Field label="선택한 집" value="없음" styles={styles} />}
    </Section>
    <Section title={result.source === 'safety_policy' ? '안전 안내' : 'AI 답변'} styles={styles}>
      {detail.result ? <>{resultFields.map(key => <Field key={key} label={labels[key]} value={result[key]} styles={styles} />)}{extraResultFields.map(key => <Field key={key} label={key} value={result[key]} styles={styles} />)}</> : <Text style={styles.muted}>저장된 최종 답변이 없습니다.</Text>}
    </Section>
    <Section title={`첨부파일 (${detail.media.length})`} styles={styles}>
      <Text style={styles.muted}>관리자 권한 확인 후 발급된 5분 만료 Signed URL로만 표시됩니다.</Text>
      <View style={styles.mediaGrid}>{detail.media.map(media => {
        const uri = urls[media.path]; const isVideo = media.mime_type.startsWith('video/');
        return <View key={media.path} style={styles.mediaItem}>{!uri ? <View style={styles.mediaLoading}><ActivityIndicator color={theme.primary} /><Text style={styles.muted}>임시 주소 발급 실패</Text></View> : isVideo ? <VideoAttachment uri={uri} name={`영상 ${media.sort_order + 1}`} duration={media.duration_seconds} /> : <TouchableOpacity accessibilityRole="button" accessibilityLabel={`사진 ${media.sort_order + 1} 확대`} onPress={() => setPreview(uri)}><Image source={{ uri }} style={styles.image} resizeMode="cover" /></TouchableOpacity>}<Text style={styles.mediaMeta}>{media.mime_type} · {(media.bytes / 1024 / 1024).toFixed(1)}MB</Text></View>;
      })}</View>
    </Section>
    <Section title="문의 연결" styles={styles}>
      {request ? <><Field label="문의번호" value={request.id} styles={styles} /><Field label="상태" value={request.status} styles={styles} /><Field label="접수일" value={new Date(request.created_at).toLocaleString('ko-KR')} styles={styles} /><Field label="업체" value={request.store?.display_name || request.store?.email || '미배정'} styles={styles} /><Field label="담당자" value={request.staff?.display_name || '미배정'} styles={styles} /><TouchableOpacity style={styles.button} onPress={() => router.push(`/admin?tab=estimates&requestId=${request.id}` as any)}><Text style={styles.buttonText}>문의 상세 보기</Text><Ionicons name="chevron-forward" size={18} color={theme.primaryText} /></TouchableOpacity></> : <Text style={styles.value}>이 사용자는 AI 답변만 확인하고 별도 문의를 접수하지 않았습니다.</Text>}
    </Section>
    <TouchableOpacity style={[styles.deleteButton, deleting && styles.disabled]} disabled={deleting} onPress={() => void removeAnalysis()}><Ionicons name="trash-outline" size={18} color={theme.danger} /><Text style={styles.deleteText}>{deleting ? '삭제 중...' : 'AI 사용내역 삭제'}</Text></TouchableOpacity>
    {error ? <Text style={styles.error}>{error}</Text> : null}
    <Modal visible={!!preview} transparent animationType="fade" onRequestClose={() => setPreview(null)}><TouchableOpacity style={styles.modal} activeOpacity={1} onPress={() => setPreview(null)}><Image source={{ uri: preview || '' }} style={styles.fullImage} resizeMode="contain" /><Text style={styles.close}>눌러서 닫기</Text></TouchableOpacity></Modal>
  </ScrollView>;
}

function makeStyles(theme: ReturnType<typeof useAppTheme>, bottom: number) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.background }, content: { width: '100%', maxWidth: 900, alignSelf: 'center', padding: 16, paddingBottom: bottom + 32, gap: 14 },
    center: { flex: 1, backgroundColor: theme.background, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
    section: { backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border, borderRadius: 12, padding: 16, gap: 13 }, sectionTitle: { color: theme.text, fontSize: 18, fontWeight: '800' },
    field: { gap: 3 }, label: { color: theme.textMuted, fontSize: 12, fontWeight: '700' }, value: { color: theme.text, fontSize: 14, lineHeight: 21 }, muted: { color: theme.textMuted, fontSize: 13, lineHeight: 20 }, error: { color: theme.danger, textAlign: 'center' },
    privateBox: { backgroundColor: theme.surfaceMuted, borderRadius: 10, padding: 12, gap: 10 }, privateTitle: { color: theme.text, fontSize: 13, fontWeight: '800' },
    mediaGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 }, mediaItem: { width: 220, maxWidth: '100%', gap: 6 }, image: { width: 220, maxWidth: '100%', height: 160, borderRadius: 8, backgroundColor: theme.surfaceMuted }, mediaLoading: { width: 220, height: 130, alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: theme.surfaceMuted, borderRadius: 8 }, mediaMeta: { color: theme.textMuted, fontSize: 11 },
    button: { minHeight: 46, borderRadius: 10, backgroundColor: theme.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 14 }, buttonText: { color: theme.primaryText, fontWeight: '800' },
    deleteButton: { minHeight: 48, borderRadius: 10, backgroundColor: theme.dangerSoft, borderWidth: 1, borderColor: theme.danger, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 }, deleteText: { color: theme.danger, fontWeight: '800' }, disabled: { opacity: 0.5 },
    modal: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', alignItems: 'center', justifyContent: 'center', padding: 16 }, fullImage: { width: '100%', height: '88%' }, close: { color: '#fff', padding: 12, fontWeight: '700' },
  });
}

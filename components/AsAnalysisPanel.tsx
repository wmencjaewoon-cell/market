import Ionicons from '@expo/vector-icons/Ionicons';
import * as Crypto from 'expo-crypto';
import type { ImagePickerAsset } from 'expo-image-picker';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useAuth } from '../contexts/AuthContext';
import { useAppTheme } from '../hooks/use-app-theme';
import {
  AS_CONSENT_VERSION,
  AS_HAZARDS,
  AsAnalysisPollingTimeoutError,
  AsAnalysisRequestError,
  clarifyAsAnalysis,
  getAnalysisStatus,
  inputSafetyResult,
  pollAnalysisUntilComplete,
  runAsAnalysis,
  type AsAnalysisResult as AnalysisResult,
  type AsAnalysisRecord,
  type AsHazard,
  type ClarificationReply,
} from '../lib/asAnalysis';
import AsAnalysisResult from './AsAnalysisResult';
import NearbyAsPlaces from './NearbyAsPlaces';

export default function AsAnalysisPanel({ homeId, assets, description, categories, symptoms, step, skipAI, disabled, onBusy, onResult, onAnswered, onConsult, onRestart }: {
  homeId?: string | null;
  assets: ImagePickerAsset[]; description: string; categories: string[]; symptoms: string[];
  step: 'question' | 'answer' | 'consult'; skipAI: boolean; disabled: boolean;
  onBusy: (busy: boolean) => void; onResult: (id: string | null) => void; onAnswered: () => void; onConsult: (store?: { id: string; name: string }) => void; onRestart: () => void;
}) {
  const { user } = useAuth();
  const theme = useAppTheme();
  const styles = useMemo(() => StyleSheet.create({
    root: { paddingVertical: 20, gap: 14, borderTopWidth: 1, borderBottomWidth: 1, borderColor: theme.border },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    title: { fontSize: 18, fontWeight: '700', color: theme.text },
    label: { color: theme.text, fontSize: 14, lineHeight: 22, fontWeight: '600' },
    text: { color: theme.textMuted, fontSize: 13, lineHeight: 21, flexShrink: 1 },
    choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
    check: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, minHeight: 44, paddingVertical: 10, flexShrink: 1 },
    button: { minHeight: 48, padding: 12, borderRadius: 6, backgroundColor: theme.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
    buttonText: { color: theme.primaryText, fontWeight: '700', fontSize: 15, lineHeight: 23, flexShrink: 1 },
    secondary: { backgroundColor: theme.surfaceMuted, borderWidth: 1, borderColor: theme.border },
    link: { minHeight: 44, flexDirection: 'row', gap: 6, alignItems: 'center', alignSelf: 'flex-start' },
    error: { color: theme.danger, fontSize: 14, lineHeight: 22 },
    bodyInput: { color: theme.text, fontSize: 15 },
    reply: { alignSelf: 'flex-end', maxWidth: '90%', padding: 12, borderRadius: 12, backgroundColor: theme.primary },
    clarificationCard: {
      gap: 14,
      padding: 16,
      borderRadius: 8,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.border,
    },

    clarificationTitle: {
      color: theme.primary,
      fontSize: 14,
      lineHeight: 21,
      fontWeight: '700',
    },

    clarificationQuestion: {
      color: theme.text,
      fontSize: 17,
      lineHeight: 26,
      fontWeight: '700',
    },

    clarificationOptions: {
      gap: 10,
    },

    clarificationButton: {
      minHeight: 52,
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.surface,
      justifyContent: 'center',
    },

    clarificationButtonText: {
      color: theme.text,
      fontSize: 14,
      lineHeight: 21,
      fontWeight: '600',
    },
  }), [theme]);
  const [safety, setSafety] = useState<'none' | 'unsure' | 'hazard' | null>(null);
  const [hazards, setHazards] = useState<AsHazard[]>([]);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<ClarificationReply | null>(null);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [needsNewAnalysis, setNeedsNewAnalysis] = useState(false);
  const [record, setRecord] = useState<AsAnalysisRecord | null>(null);
  const [policyAnswer, setPolicyAnswer] = useState<AnalysisResult | null>(null);
  const analysisId = useRef<string | null>(null);
  const locked = useRef(false);
  const mounted = useRef(true);
  const polling = useRef<AbortController | null>(null);
  const safetyPreview = inputSafetyResult({ description, categories, symptoms, safety_answer: safety ?? 'unsure', hazards, media: [], consent_version: AS_CONSENT_VERSION });
  const actionLabel = busy ? progress || '답변 준비 중...' : notice ? '결과 다시 확인' : needsNewAnalysis ? '새 분석으로 질문하기' : error ? '다시 질문하기' : '질문하기';
  const clarification = !policyAnswer && record?.result?.recommended_action === 'needs_more_info'
    ? record.result.clarification ?? null : null;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; polling.current?.abort(); onBusy(false); }; }, [onBusy]);

  const invalidate = () => {
    polling.current?.abort();
    analysisId.current = null;
    setRecord(null); setPolicyAnswer(null); setPending(null); setDraft('');
    setError(''); setNotice(''); setNeedsNewAnalysis(false); onResult(null);
  };

  const display = (next: AsAnalysisRecord) => {
    if (!mounted.current) return;
    if (!next.result || next.status !== 'completed') throw new Error(next.error_message || '분석 결과를 확인하지 못했습니다.');
    setPolicyAnswer(null); setRecord(next);
    setPending(null); setDraft('');
    onResult(next.result.recommended_action === 'needs_more_info' && next.result.clarification ? null : next.id);
    onAnswered();
  };

  const analyze = async () => {
    if (locked.current || disabled || skipAI) return;
    if (!description.trim() && !symptoms.length) { setError('증상을 선택하거나 간단히 입력해 주세요.'); return; }
    // 위험 징후는 로그인/외부 AI 응답을 기다리지 않고 정적 안전 안내로 분기한다.
    if (safetyPreview) { setPolicyAnswer(safetyPreview); onResult(null); setError(''); onAnswered(); return; }
    if (!user) { router.push('/login?redirect=/estimate/create' as any); return; }
    if (!safety || (safety === 'hazard' && !hazards.length)) { setError('위험 여부와 해당 분야를 선택해 주세요.'); return; }
    if (!consent) { setError('증상과 첨부파일(선택)의 AI 전송에 동의해 주세요.'); return; }
    Keyboard.dismiss();
    locked.current = true;
    setBusy(true); onBusy(true); setError(''); setNotice('');
    try {
      // New drafts do not spend an answer allowance, but may call the provider.
      // Restart only on an explicit press, never automatically after exhaustion.
      if (needsNewAnalysis) invalidate();
      const controller = new AbortController();
      polling.current = controller;
      const signal = controller.signal;
      const onProgress = (label: string) => { if (mounted.current) setProgress(label); };
      if (analysisId.current) {
        const previous = await getAnalysisStatus(analysisId.current).catch(() => null);
        if (!mounted.current) return;
        if (previous?.status === 'completed') return display(previous);
        if (previous?.status === 'processing') {
          onProgress('분석 결과 확인 중...');
          return display(await pollAnalysisUntilComplete(previous.id, { signal }));
        }
        if (previous?.answers?.length && pending && clarification) {
          return display(await clarifyAsAnalysis({ id: previous.id, question: clarification.question, reply: pending,
            onProgress, signal, onAccepted: () => {} }));
        }
      }
      analysisId.current ??= Crypto.randomUUID();
      display(await runAsAnalysis({
        id: analysisId.current, assets, signal, onProgress,
        input: { home_id: homeId ?? null, description, categories, symptoms, safety_answer: safety, hazards, consent_version: AS_CONSENT_VERSION },
      }));
    } catch (failure) {
      if (mounted.current) {
        if (failure instanceof AsAnalysisPollingTimeoutError) {
          setNotice(failure.message); setError(''); onResult(null); return;
        }
        if (failure instanceof Error && failure.name === 'AbortError') return;
        const restart = failure instanceof AsAnalysisRequestError && failure.needsNewAnalysis;
        setNeedsNewAnalysis(restart);
        setError(restart ? '이 분석은 더 이상 재시도할 수 없습니다. 새 분석으로 질문해 주세요. 실패한 분석은 이용 횟수에 포함되지 않습니다.'
          : failure instanceof Error ? failure.message : '분석에 실패했습니다. 다시 시도해 주세요.');
      }
    } finally {
      polling.current = null;
      locked.current = false;
      if (mounted.current) { setBusy(false); onBusy(false); }
    }
  };
  const answerClarification = async (reply: ClarificationReply) => {
    if (locked.current || disabled || !analysisId.current || !clarification) return;
    Keyboard.dismiss();
    if ('text' in reply) {
      const warning = inputSafetyResult({ description: reply.text, categories: [], symptoms: [], safety_answer: 'none',
        hazards: [], media: [], consent_version: AS_CONSENT_VERSION });
      if (warning) {
        // Show the warning immediately, even offline. The server also checks
        // stored answers before signing media or dispatching the Core job.
        setPolicyAnswer(warning); onResult(null); onAnswered();
      }
    }
    locked.current = true;
    const controller = new AbortController();
    polling.current = controller;
    setBusy(true); onBusy(true); setError(''); setNotice('');
    try {
      display(await clarifyAsAnalysis({
        id: analysisId.current, question: clarification.question, reply, signal: controller.signal,
        onProgress: label => { if (mounted.current) setProgress(label); },
        onAccepted: () => { if (mounted.current) setPending(reply); },
      }));
    } catch (failure) {
      if (!mounted.current || controller.signal.aborted) return;
      if (failure instanceof AsAnalysisPollingTimeoutError) setNotice(failure.message);
      else {
        setNeedsNewAnalysis(failure instanceof AsAnalysisRequestError && failure.needsNewAnalysis);
        setError(failure instanceof Error ? failure.message : '답변을 반영하지 못했습니다.');
      }
    } finally {
      polling.current = null;
      locked.current = false;
      if (mounted.current) { setBusy(false); onBusy(false); setProgress(''); }
    }
  };

  return (
    <View style={[styles.root, (step === 'consult' || (skipAI && !safetyPreview)) && { display: 'none' }]} testID="as-analysis-panel">
      {step === 'question' ? <>
      {safetyPreview ? <AsAnalysisResult result={safetyPreview} /> : null}
      {!skipAI ? <>
      <View style={styles.row}><Ionicons name="scan-outline" size={22} color={theme.primary} /><Text style={styles.title}>AI 사전 분석</Text></View>
      <Text style={styles.text}>첨부 선택 · 사진 최대 5장 · 영상 1개, 60초 이하</Text>
      <Text style={styles.text}>최근 24시간의 완료된 분석만 이용 한도에 포함됩니다.</Text>
      <Text style={styles.label}>전기·가스·누전·벽 내부 배관·구조 균열·천장 누수·보일러 문제가 관련되어 있나요?</Text>
      <View style={styles.choices}>
        {([['none', '아니요'], ['hazard', '해당해요'], ['unsure', '잘 모르겠어요']] as const).map(([value, label]) => <TouchableOpacity key={value} style={styles.check} disabled={busy} accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: safety === value }} onPress={() => { invalidate(); setSafety(value); setHazards([]); }}>
          <Ionicons name={safety === value ? 'radio-button-on' : 'radio-button-off'} size={21} color={theme.primary} /><Text style={styles.label}>{label}</Text>
        </TouchableOpacity>)}
      </View>
      {safety === 'hazard' ? <View style={styles.choices}>{Object.entries(AS_HAZARDS).map(([key, label]) => <TouchableOpacity key={key} style={styles.check} disabled={busy} accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked: hazards.includes(key as AsHazard) }} onPress={() => {
        invalidate(); setHazards(previous => previous.includes(key as AsHazard) ? previous.filter(item => item !== key) : [...previous, key as AsHazard]);
      }}><Ionicons name={hazards.includes(key as AsHazard) ? 'checkbox' : 'square-outline'} size={21} color={theme.primary} /><Text style={styles.label}>{label}</Text></TouchableOpacity>)}</View> : null}
      {!safetyPreview ? <>
      <TouchableOpacity style={styles.check} disabled={busy} accessibilityRole="checkbox" accessibilityLabel="AI 분석 전송 동의" accessibilityState={{ checked: consent }} aria-checked={consent} onPress={() => { invalidate(); setConsent(value => !value); }}>
        <Ionicons name={consent ? 'checkbox' : 'square-outline'} size={22} color={theme.primary} />
        <Text style={styles.text}>증상과 추가 답변, 첨부한 사진·영상을 AI 분석 서버로 전송하는 데 동의합니다.
  상담 단계의 연락처·주소는 AI 분석에 전송하지 않습니다.
  개인정보·민감정보·기밀정보가 없는 자료만 사용해 주세요.
  분석은 확정 진단이 아닙니다.</Text>
      </TouchableOpacity>
      <Text style={styles.text}>문의하지 않은 분석은 30일 보관 후 삭제합니다. 상담 요청 시 해당 문의의 담당자에게 분석 결과가 전달됩니다.</Text>
      </> : null}
      </> : null}
      {!skipAI ? <TouchableOpacity style={[styles.button, (busy || disabled) && { opacity: 0.6 }]} disabled={busy || disabled} accessibilityRole="button" accessibilityLabel={actionLabel} accessibilityState={{ busy }} onPress={() => void analyze()}>
        {busy ? <ActivityIndicator color={theme.primaryText} /> : <Ionicons name={error ? 'refresh-outline' : 'scan-outline'} size={20} color={theme.primaryText} />}
        <Text style={styles.buttonText}>{actionLabel}</Text>
      </TouchableOpacity> : null}
      {!skipAI && error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
      {!skipAI && notice ? <Text style={styles.text} accessibilityLiveRegion="polite">{notice}</Text> : null}
      {!skipAI && error && analysisId.current && !needsNewAnalysis ? <TouchableOpacity style={styles.link} disabled={busy || disabled} accessibilityRole="button" accessibilityLabel="새 분석 준비" onPress={invalidate}><Ionicons name="refresh-outline" size={18} color={theme.primary} /><Text style={[styles.label, { color: theme.primary }]}>새 분석 준비</Text></TouchableOpacity> : null}
      {!skipAI && error ? <TouchableOpacity style={[styles.button, styles.secondary]} disabled={busy || disabled} accessibilityRole="button" accessibilityLabel="답변 없이 문의하기" onPress={() => { invalidate(); onConsult(); }}><Ionicons name="chatbubble-outline" size={19} color={theme.text} /><Text style={[styles.buttonText, { color: theme.text }]}>답변 없이 문의하기</Text></TouchableOpacity> : null}
      </> : null}
      {step === 'answer' && (record?.result || policyAnswer) ? <>
        {clarification ? <View style={styles.clarificationCard} testID="as-followup">
          <Text style={styles.clarificationTitle}>AI 추가 확인</Text>
          {record?.answers?.map(answer => <View key={answer.question} style={{ gap: 8 }}>
            <Text style={styles.label}>{answer.question}</Text>
            <View style={styles.reply}><Text style={styles.buttonText}>{answer.label}</Text></View>
          </View>)}
          <Text style={styles.clarificationQuestion} accessibilityLiveRegion="polite">{clarification.question}</Text>
          {pending ? <View style={styles.reply}><Text style={styles.buttonText}>
            {'text' in pending ? pending.text : clarification.options.find(option => option.value === pending.value)?.label}
          </Text></View> : <>
            <View style={styles.clarificationOptions}>
              {clarification.options.map(option => <TouchableOpacity key={option.value} style={styles.clarificationButton}
                disabled={busy || disabled} accessibilityRole="button" accessibilityLabel={option.label}
                onPress={() => void answerClarification({ value: option.value })}>
                <Text style={styles.clarificationButtonText}>{option.label}</Text>
              </TouchableOpacity>)}
            </View>
            <TextInput style={[styles.clarificationButton, styles.bodyInput]} value={draft} onChangeText={setDraft}
              editable={!busy && !disabled} maxLength={120} multiline placeholder="직접 입력 (120자 이내)"
              placeholderTextColor={theme.textMuted} accessibilityLabel="추가 답변 직접 입력" />
            <TouchableOpacity style={[styles.button, !draft.trim() && { opacity: 0.5 }]} accessibilityRole="button"
              disabled={busy || disabled || !draft.trim()} onPress={() => void answerClarification({ text: draft.trim() })}>
              <Text style={styles.buttonText}>답변 보내기</Text>
            </TouchableOpacity>
          </>}
          {busy ? <View style={styles.row}><ActivityIndicator color={theme.primary} /><Text style={styles.text}>{progress}</Text></View> : null}
          {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
          {notice ? <Text style={styles.text}>{notice}</Text> : null}
          {pending && !busy && !needsNewAnalysis ? <TouchableOpacity style={styles.button} accessibilityRole="button"
            onPress={() => void answerClarification(pending)}><Text style={styles.buttonText}>결과 다시 확인</Text></TouchableOpacity> : null}
        </View> : <>
          <AsAnalysisResult result={(policyAnswer ?? record?.result)!} analysisId={policyAnswer ? undefined : record?.id} />
          {policyAnswer && error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
          {(!policyAnswer && record?.result) || (user && policyAnswer?.recommended_action === 'expert_required')
            ? <NearbyAsPlaces onSelectService={busy || disabled ? undefined : onConsult} analysisId={policyAnswer ? undefined : record?.id} homeId={homeId} result={(policyAnswer ?? record?.result)!} /> : null}
        </>}
        <TouchableOpacity style={styles.button} disabled={busy || disabled} accessibilityRole="button" onPress={() => onConsult()}>
          <Ionicons name="chatbubble-outline" size={19} color={theme.primaryText} />
          <Text style={styles.buttonText}>{clarification ? '답변 없이 문의하기' : '문의하기'}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.link} disabled={busy || disabled} accessibilityRole="button" onPress={onRestart}>
          <Ionicons name="refresh-outline" size={18} color={theme.primary} /><Text style={styles.label}>새 진단 시작</Text>
        </TouchableOpacity>
      </> : null}
      {user ? <TouchableOpacity style={styles.link} accessibilityRole="button" onPress={() => router.push('/my/as-analyses' as any)}><Ionicons name="time-outline" size={18} color={theme.primary} /><Text style={[styles.label, { color: theme.primary }]}>내 분석 내역</Text></TouchableOpacity> : null}
    </View>
  );
}

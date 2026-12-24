import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useMemo, useState } from 'react';
import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useAppTheme } from '../hooks/use-app-theme';
import { AS_HAZARDS, AS_RESULT_LABELS, type AsAnalysisResult as AnalysisResult } from '../lib/asAnalysis';
import { supabase } from '../lib/supabase';
import AsRepairResources from './AsRepairResources';

const riskLabels = { low: '낮음', medium: '보통', high: '높음', unknown: '확인 필요' };
// Core's market callback omits the Web trace. Use the common action-to-difficulty mapping.
const difficulty = { self_repair: '쉬움', complex: '보통', expert_required: '어려움', emergency: '판단 보류', needs_more_info: '확인 필요' };

export default function AsAnalysisResult({ result, analysisId }: { result: AnalysisResult; analysisId?: string }) {
  const theme = useAppTheme();

  const [approvedGuide, setApprovedGuide] = useState<string | null>(null);
  const guideRevision = result.guide ? `${result.guide.key}:${result.guide.reviewed_at}` : null;
  const isSelfRepair = result.recommended_action === 'self_repair' && result.diy_possible === true
    && result.risk_level === 'low' && result.safety_uncertain === false && result.hazards?.length === 0;
  const useGuide = !!result.guide && (result.procedure_source === 'guide' || !result.procedure_source);
  const showGuide = isSelfRepair && useGuide && !!guideRevision && approvedGuide === guideRevision;
  const showManual = isSelfRepair && result.procedure_source === 'ai'
    && result.repair_steps?.length > 0 && result.stop_conditions?.length > 0;
  const canRepair = showGuide || showManual;
  const isComplex = result.recommended_action === 'complex';
  const needsProfessional =
    result.recommended_action === 'complex' ||
    result.recommended_action === 'expert_required';
  useEffect(() => {
    let active = true;
    setApprovedGuide(null);
    if (result.recommended_action === 'self_repair' && result.guide) {
      void supabase.from('as_repair_guides').select('key,reviewed_at').eq('key', result.guide.key).eq('status', 'published')
        .not('reviewed_by', 'is', null).maybeSingle().then(({ data, error }) => {
          if (active && !error && data && `${data.key}:${data.reviewed_at}` === guideRevision) setApprovedGuide(guideRevision);
        });
    }
    return () => { active = false; };
  }, [guideRevision, result.guide, result.recommended_action]);
  const styles = useMemo(() => StyleSheet.create({
    root: { gap: 14, paddingVertical: 16, borderTopWidth: 1, borderTopColor: theme.border },
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    title: { fontSize: 17, lineHeight: 25, fontWeight: '700', color: theme.text, flex: 1 },
    label: { color: theme.text, fontSize: 14, lineHeight: 22, fontWeight: '700' },
    body: { color: theme.text, fontSize: 14, lineHeight: 23 },
    muted: { color: theme.textMuted, fontSize: 13, lineHeight: 21 },
    section: { gap: 6 },
    warning: { padding: 12, gap: 6, backgroundColor: theme.warningBg, borderRadius: 6 },
    warningText: { color: theme.warningText, fontSize: 14, lineHeight: 23 },
    bullet: { color: theme.textMuted, width: 24, fontSize: 14, lineHeight: 23 },
    text: { flex: 1, color: theme.text, fontSize: 14, lineHeight: 23 },
    emergency: { minHeight: 48, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.danger, padding: 12, borderRadius: 6 },
  }), [theme]);
  const list = (title: string, items: string[] | null | undefined, numbered = false) => {
    if (!Array.isArray(items) || items.length === 0) return null;
    return (
      <View style={styles.section}>
        <Text style={styles.label}>{title}</Text>
        {items.map((item, index) => (
          <View key={index} style={styles.row}>
            <Text style={styles.bullet}>{numbered ? `${index + 1}.` : '-'}</Text>
            <Text style={styles.text} selectable>{item}</Text>
          </View>
        ))}
      </View>
    );
  };
  return (
    <View style={styles.root} testID="as-analysis-result">
      <Text style={styles.muted}>{result.source === 'safety_policy' ? '위험 확인 결과 · AI 미분석' : 'AI 사전 분석 · 확정 진단 아님'}</Text>
      <View style={styles.row}>
        <Ionicons name={canRepair ? 'checkmark-circle-outline' : 'shield-outline'} size={23} color={result.risk_level === 'high' ? theme.danger : theme.primary} />
        <Text style={styles.title}>
          {result.recommended_action === 'self_repair' && !canRepair
            ? '셀프 가이드 확인이 필요해요' : AS_RESULT_LABELS[result.recommended_action]}
        </Text>
      </View>
      <Text style={styles.label}>{result.issue_area}</Text>
      <Text style={styles.body} selectable>{result.problem_summary}</Text>
      <Text style={styles.label}>판단 근거</Text>
      <Text style={styles.body} selectable>{result.reason}</Text>
      <View style={styles.section}>
        <Text style={styles.label}>위험도 · {riskLabels[result.risk_level] ?? '확인 필요'}</Text>
        <Text style={styles.body}>예상 난이도 · {result.source === 'safety_policy' || result.safety_uncertain
          ? '판단 보류' : difficulty[result.recommended_action]}</Text>
        <Text style={styles.body}>자가 수리 · {canRepair ? '가능' : result.diy_possible === false ? '권장하지 않음' : '확인 필요'}</Text>
      </View>
      {result.hazards.length ? <Text style={styles.warningText}>셀프 수리 제외: {result.hazards.map(key => AS_HAZARDS[key]).join(' · ')}</Text> : null}
      <View style={styles.warning}><Text style={styles.warningText}>{result.safety_warning}</Text></View>
      {result.recommended_action === 'emergency' ? <TouchableOpacity style={styles.emergency} accessibilityRole="link" onPress={() => { void Linking.openURL('tel:119').catch(() => { /* The visible 119 number remains available on devices without a dialer. */ }); }}>
        <Ionicons name="call-outline" size={20} color="#fff" /><Text style={[styles.label, { color: '#fff' }]}>긴급 위험 시 119</Text>
      </TouchableOpacity> : null}
      {list('관찰한 내용', result.observations)}

      {list('예상 원인', result.possible_causes)}
      {!result.possible_causes?.length && result.recommended_action !== 'emergency'
        ? <Text style={styles.muted}>예상 원인은 추가 점검이 필요해요.</Text> : null}
      {result.repairability !== 'unknown' ? <Text style={styles.muted}>
        {result.repairability === 'replacement_possible'
          ? '부품 교체로 해결될 가능성이 있습니다. 규격·호환성과 실제 손상 상태는 별도 확인이 필요합니다.'
          : '수리로 해결될 가능성이 있습니다. 실제 상태에 따라 작업 범위가 달라질 수 있습니다.'}
      </Text> : null}
      {list('안전하게 확인할 수 있는 내용', result.safe_checks, true)}
      {needsProfessional ? <>
        {result.professional_checks?.length ? list('전문가 점검 범위', result.professional_checks)
          : <Text style={styles.body}>전문가 점검 범위 · {result.issue_area}의 증상과 현장 안전 상태</Text>}
        {isComplex ? list('예상되는 수리 과정', result.repair_overview, true) : null}
        {(isComplex && result.professional_tools?.length > 0) || result.likely_parts?.length > 0 ? <View style={styles.section}>
          <Text style={styles.label}>수리에 필요할 수 있는 물품</Text>
          {isComplex ? list('전문가 작업용 공구 및 준비물', result.professional_tools) : null}
          {list('예상 교체 제품·부품·자재', result.likely_parts)}
          <Text style={styles.muted}>전문가 점검 후 실제 교체 필요 여부와 제품 규격 및 호환성을 확인해 주세요.</Text>
        </View> : null}
      </> : null}
      {list('추가 확인이 필요한 내용', result.follow_up_questions)}
      {showGuide && result.guide ? <>
        <Text style={styles.label}>{result.guide.title}</Text>
        <Text style={styles.body}>{result.guide.applicability}</Text>
        {list('준비물', result.guide.tools)}
        {list('셀프 수리 방법', result.guide.steps, true)}
        {list('주의사항', result.guide.warnings)}
        {list('작업을 중단해야 하는 경우', result.guide.stop_conditions)}
      </> : null}
      {showManual ? <>
        {list('공구 및 준비물', result.tools)}
        {list('교체 제품·부품·자재', result.parts)}
        {list('작업을 중단해야 하는 경우', result.stop_conditions)}
        {/* The last validated Core step is the verification phase. */}
        {list('셀프 수리 방법', result.repair_steps.length > 1 ? result.repair_steps.slice(0, -1) : result.repair_steps, true)}
        {result.repair_steps.length > 1 ? list('완료 확인', result.repair_steps.slice(-1)) : null}
      </> : null}
      {canRepair && (!showManual || result.repair_steps.length === 1)
        ? <Text style={styles.body}>완료 확인 · 증상이 계속되거나 중단 조건에 해당하면 작업을 멈추고 문의해 주세요.</Text> : null}
      {canRepair && analysisId ? <AsRepairResources key={analysisId} analysisId={analysisId} result={result} /> : null}
      {isSelfRepair && !canRepair ? <Text style={styles.muted}>현재 가이드와 검수 상태를 확인할 수 없습니다. 수리 절차는 상담으로 확인해 주세요.</Text> : null}
      {list('분석의 한계', result.limitations)}
    </View>
  );
}

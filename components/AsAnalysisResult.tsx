import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useMemo, useState } from 'react';
import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useAppTheme } from '../hooks/use-app-theme';
import { AS_HAZARDS, reportLabel, reportStatus, type AsAnalysisResult as AnalysisResult } from '../lib/asAnalysis';
import { supabase } from '../lib/supabase';
import AsRepairResources from './AsRepairResources';
import AutoRepairSteps from './AutoRepairSteps';


const riskLabels = { low: '낮음', medium: '보통', high: '높음', unknown: '확인 필요' };
const difficultyLabels = { easy: '쉬움', moderate: '보통', hard: '어려움', unknown: '판단 보류' };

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
  const status = reportStatus(result);
  const withheld = status === 'insufficient' || status === 'manual_unavailable';
  const needsProfessional = !withheld && ['complex', 'expert_required'].includes(result.recommended_action);
  const difficultyText = result.difficulty ? difficultyLabels[result.difficulty] : '확인 필요';
  const steps = showManual ? result.repair_steps : [];
  const conditions = /^작업 가능 조건 확인\s*[:：]/.test(steps[0] ?? '') ? steps[0].replace(/^작업 가능 조건 확인\s*[:：]\s*/, '') : '';
  const instructions = conditions ? steps.slice(1) : steps;
  const lastTitle = (
    instructions[instructions.length - 1] ?? ''
  )
    .split(/[:：\n]/, 1)[0]
    .trim();

  const hasVerification =
    instructions.length > 1 &&
    /(?:확인|검사|점검|검증|테스트)$/.test(lastTitle);
  const facts = [
    ['위험도', riskLabels[result.risk_level] ?? '확인 필요'],
    ['예상 난이도', difficultyText],
    ['자가 수리', withheld ? '판단 보류' : result.diy_possible === true ? '가능' : result.diy_possible === false ? '비권장' : '확인 필요'],
  ];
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
    facts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    fact: { flexGrow: 1, flexBasis: 72, paddingVertical: 8, borderColor: theme.border, borderWidth: 1, borderRadius: 8, alignItems: 'center' },
    step: { flex: 1, gap: 3 },
    warning: { padding: 12, gap: 6, backgroundColor: theme.warningBg, borderRadius: 6 },
    warningText: { color: theme.warningText, fontSize: 14, lineHeight: 23 },
    bullet: { color: theme.textMuted, width: 24, fontSize: 14, lineHeight: 23 },
    text: { flex: 1, color: theme.text, fontSize: 14, lineHeight: 23 },
    emergency: { minHeight: 48, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.danger, padding: 12, borderRadius: 6 },
  }), [theme]);
  // Only collapse identical narrative lines. Repeated steps can be essential.
  const key = (text: string) => text.normalize('NFKC').replace(/\s|[.!。]+$/g, '').toLowerCase();
  const seen = new Set([key(result.reason), key(result.safety_warning)]);
  const list = (title: string, items?: string[] | null, numbered = false, narrative = false) => {
    const used = narrative ? seen : new Set<string>();
    const rows = items?.filter(item => {
      if (!item.trim()) return false;
      if (numbered && !narrative) return true;
      if (used.has(key(item))) return false;
      used.add(key(item));
      return true;
    });
    if (!rows?.length) return null;
    return (
      <View style={styles.section}>
        <Text style={styles.label}>{title}</Text>
        {rows.map((item, index) => {
const step =
  numbered &&
  /^([^:：\n]{1,45})[:：]\s+(.+)$/s.exec(item);

return (
  <View key={index} style={styles.row}>
    <Text style={styles.bullet}>
      {numbered ? String(index + 1) + '.' : '•'}
    </Text>

    <View style={styles.step}>
      {step ? (
        <>
          <Text style={styles.label} selectable>
            {step[1]}
          </Text>

          <Text style={styles.body} selectable>
            {step[2]}
          </Text>
        </>
      ) : (
        <Text style={styles.body} selectable>
          {item}
        </Text>
      )}


    </View>
  </View>
);
        })}
      </View>
    );
  };
  const source = showGuide ? result.guide?.steps ?? [] : instructions;
  const supply = (item: string) => {
    const name = item.replace(/^(?:공구|부품|자재|재료|소모재)\s*[:：·]\s*/, '');
    const matches = source.flatMap((step, index) => {
      if (!key(step).includes(key(name))) return [];
      const [title, detail] = step.split(/[:：]\s*/, 2);
      const position = hasVerification && index === source.length - 1 ? '완료 확인' : String(index + 1) + '단계';
      return [{ title: position + (detail ? ' ' + title : ''), detail: detail || title }];
    });
    const check = matches.find(({ detail }) => /규격|호환|치수|크기|지름|길이|두께|모양|맞는|대조|비교|동일|[0-9]\s*(?:mm|cm|㎜)/i.test(detail));
    return [name, matches.length ? '용도 · ' + matches.map(m => m.title).join(', ') : '',
      check ? '규격·호환 확인 · ' + check.detail : '규격·호환 확인 · 기존 제품의 모델명과 제조사 규격표를 대조하세요.']
      .filter(Boolean).join('\n');
  };
  const parts = result.parts ?? [];
  const labelled = parts.filter(item => /^(?:자재|재료|소모재)\s*[:：·]|(?:자재|재료|소모재)$/.test(item));
  const materials = [...(result.materials ?? []), ...labelled];
  const supplies = canRepair ? <>
    {list('공구', (showGuide ? result.guide?.tools : result.tools)?.map(supply))}
    {list('부품', parts.filter(item => !materials.includes(item)).map(supply))}
    {list('자재', materials.map(supply))}
  </> : null;

  const showSummary = !seen.has(key(result.problem_summary));
  if (showSummary) seen.add(key(result.problem_summary));
  return (
    <View style={styles.root} testID="as-analysis-result">
      <Text style={styles.muted}>{result.source === 'safety_policy' ? '위험 확인 결과 · AI 미분석' : 'AI 사전 분석 · 확정 진단 아님'}</Text>
      <View style={styles.row}>
        <Ionicons name={canRepair ? 'checkmark-circle-outline' : 'shield-outline'} size={23} color={result.risk_level === 'high' ? theme.danger : theme.primary} />
        <Text style={styles.title}>
          {result.recommended_action === 'self_repair' && !canRepair
            ? '셀프 가이드 확인이 필요해요' : reportLabel(result)}
        </Text>
      </View>
      <Text style={styles.label}>{result.issue_area}</Text>
      {showSummary ? <Text style={styles.body} selectable>{result.problem_summary}</Text> : null}
      <Text style={styles.label}>판단 근거</Text>
      <Text style={styles.body} selectable>{result.reason}</Text>
      <View style={styles.facts}>
        {facts.map(([name, value]) => <View key={name} style={styles.fact}>
          <Text style={styles.muted}>{name}</Text><Text style={styles.label}>{value}</Text>
        </View>)}
      </View>
      {result.hazards.length ? <Text style={styles.warningText}>셀프 수리 제외: {result.hazards.map(key => AS_HAZARDS[key]).join(' · ')}</Text> : null}
      <View style={styles.warning}><Text style={styles.warningText}>{result.safety_warning}</Text></View>
      {result.recommended_action === 'emergency' ? <TouchableOpacity style={styles.emergency} accessibilityRole="link" onPress={() => { void Linking.openURL('tel:119').catch(() => { /* The visible 119 number remains available on devices without a dialer. */ }); }}>
        <Ionicons name="call-outline" size={20} color="#fff" /><Text style={[styles.label, { color: '#fff' }]}>긴급 위험 시 119</Text>
      </TouchableOpacity> : null}
      {list('예상 원인', result.possible_causes, false, true)}
      {list('관찰한 내용', result.observations, false, true)}
      {!result.possible_causes?.length && result.recommended_action !== 'emergency'
        ? <Text style={styles.muted}>예상 원인은 추가 점검이 필요해요.</Text> : null}
      {!withheld && result.repairability !== 'unknown' ? <Text style={styles.muted}>
        {result.repairability === 'replacement_possible'
          ? '부품 교체로 해결될 가능성이 있습니다. 규격·호환성과 실제 손상 상태는 별도 확인이 필요합니다.'
          : '수리로 해결될 가능성이 있습니다. 실제 상태에 따라 작업 범위가 달라질 수 있습니다.'}
      </Text> : null}
      {list('안전하게 확인할 수 있는 내용', result.safe_checks, true)}
      {needsProfessional ? <>
        {result.professional_checks?.length ? list('전문가 점검 범위', result.professional_checks)
          : <Text style={styles.body}>전문가 점검 범위 · {result.issue_area}의 증상과 현장 안전 상태</Text>}
        {result.repair_overview?.length ? list('예상 수리 과정', result.repair_overview, true)
          : <Text style={styles.muted}>구체적인 수리 과정은 현장 점검 후 업체에 확인해 주세요.</Text>}
        {result.professional_tools?.length > 0 || result.likely_parts?.length > 0 ? <View style={styles.section}>
          <Text style={styles.label}>수리에 필요할 수 있는 물품</Text>
          {list('전문가 작업용 공구 및 준비물', result.professional_tools)}
          {list('예상 교체 제품·부품·자재', result.likely_parts)}
          <Text style={styles.muted}>전문가 점검 후 실제 교체 필요 여부와 제품 규격 및 호환성을 확인해 주세요.</Text>
        </View> : null}
      </> : null}
      {withheld ? list('상담 시 확인할 내용', result.professional_checks, false, true) : null}
      {list('추가 확인이 필요한 내용', result.follow_up_questions, false, true)}
      {showGuide && result.guide ? <>
        <Text style={styles.label}>{result.guide.title}</Text>
        <Text style={styles.body}>{result.guide.applicability}</Text>
        {supplies}
        <AutoRepairSteps
          analysisId={analysisId}
          result={result}
          steps={result.guide.steps}
        />
        {list('주의사항', result.guide.warnings)}
        {list('작업을 중단해야 하는 경우', result.guide.stop_conditions)}
      </> : null}
      {showManual ? <>
        {conditions ? list('작업 전 확인', [conditions]) : null}
        {supplies}
        {list('주의사항 · 작업을 중단해야 하는 경우', result.stop_conditions)}
        <AutoRepairSteps
          analysisId={analysisId}
          result={result}
          steps={
            hasVerification
              ? instructions.slice(0, -1)
              : instructions
          }
        />
        {hasVerification ? <AutoRepairSteps analysisId={analysisId} result={result}
          heading="완료 확인" steps={instructions.slice(-1)} /> : null}
      </> : null}
      {canRepair && !hasVerification
        ? <Text style={styles.body}>완료 확인 · 증상이 계속되거나 중단 조건에 해당하면 작업을 멈추고 문의해 주세요.</Text> : null}
      {canRepair && analysisId ? <AsRepairResources key={analysisId} analysisId={analysisId} result={result} /> : null}
      {isSelfRepair && !canRepair ? <Text style={styles.muted}>현재 가이드와 검수 상태를 확인할 수 없습니다. 수리 절차는 상담으로 확인해 주세요.</Text> : null}
      {list('분석의 한계', result.limitations, false, true)}
    </View>
  );
}

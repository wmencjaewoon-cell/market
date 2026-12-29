import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useAppTheme } from '../hooks/use-app-theme';
import type { AsAnalysisResult as AnalysisResult } from '../lib/asAnalysis';
import { supabase } from '../lib/supabase';

type NearbyPlace = {
  id?: string;
  name: string;
  distance_m: number | null;
  category: string;
  address: string;
  phone: string | null;
  intro?: string | null;
  place_url?: string | null;
  verified?: boolean;
  accepts_inquiries?: boolean;
  latitude: number;
  longitude: number;
  features: string[];
  kind: 'supplies' | 'service';
  // 검색에 사용된 물품이며, 실제 판매 여부나 재고를 보장하지 않습니다.
  matched_items?: string[];
  matched_queries?: string[];
  internal: boolean;
};

type NearbyState = {
  requestKey: string;
  serviceRadius?: number;
  places: NearbyPlace[];
  busy: boolean;
  error: string;
};

const MAX_RESULTS_PER_KIND = 5;

function getDisplayOptions(result: AnalysisResult) {
  const isSelfRepair = result.recommended_action === 'self_repair';
  const needsProfessional =
    result.recommended_action === 'complex' ||
    result.recommended_action === 'expert_required';

  // 셀프 수리도 사용자가 원하면 수리 업체에 맡길 수 있습니다.
  const shouldShowServices = isSelfRepair || needsProfessional;

  // 최종 안전 정책을 통과한 구매처 정보만 표시합니다.
  // 과거 분석에는 purchase_search가 없을 수 있습니다.
  const shouldShowSupplies =
    shouldShowServices &&
    result.safety_uncertain === false &&
    Array.isArray(result.hazards) &&
    result.hazards.length === 0 &&
    (isSelfRepair
      ? result.risk_level === 'low'
      : result.risk_level === 'low' || result.risk_level === 'medium') &&
    Array.isArray(result.purchase_search) &&
    result.purchase_search.some(entry =>
      typeof entry?.item === 'string' &&
      entry.item.trim().length > 0 &&
      Array.isArray(entry.store_types) &&
      entry.store_types.length > 0
    );

  return {
    isSelfRepair,
    shouldShowSupplies,
    shouldShowServices,
    shouldLoadPlaces: shouldShowSupplies || shouldShowServices,
  };
}

function selectVisiblePlaces(places: NearbyPlace[], kind: NearbyPlace['kind']) {
  // 서버에서 이미 종류별 5개로 제한하지만, 화면에서도 한번 더 보장합니다.
  const distance = (place: NearbyPlace) =>
    typeof place.distance_m === 'number' && Number.isFinite(place.distance_m)
      ? place.distance_m
      : Number.MAX_SAFE_INTEGER;

  return places
    .filter(place => place.kind === kind)
    .sort((a, b) => distance(a) - distance(b))
    .slice(0, MAX_RESULTS_PER_KIND);
}

export default function NearbyAsPlaces({
  analysisId,
  homeId,
  result,
  onSelectService,
}: {
  analysisId?: string;
  homeId: string | null | undefined;
  result: AnalysisResult;
  onSelectService?: (store: { id: string; name: string }) => void;
}) {
  const theme = useAppTheme();
  const {
    isSelfRepair,
    shouldShowSupplies,
    shouldShowServices,
    shouldLoadPlaces,
  } = getDisplayOptions(result);

  const styles = useMemo(() => StyleSheet.create({
    root: { gap: 20, paddingTop: 8 },
    section: { gap: 10 },
    heading: { color: theme.text, fontSize: 18, lineHeight: 27, fontWeight: '800' },
    help: { color: theme.textMuted, fontSize: 13, lineHeight: 20 },
    card: { padding: 15, gap: 7, borderRadius: 14, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface },
    top: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    name: { flex: 1, color: theme.text, fontSize: 16, fontWeight: '800', lineHeight: 23 },
    distance: { color: theme.primary, fontSize: 13, fontWeight: '800' },
    text: { color: theme.textMuted, fontSize: 13, lineHeight: 20 },
    itemLabel: { color: theme.text, fontSize: 13, lineHeight: 20, fontWeight: '700' },
    features: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    feature: { color: theme.text, backgroundColor: theme.surfaceMuted, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 999, fontSize: 11, overflow: 'hidden' },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
    button: { minHeight: 42, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', gap: 5 },
    buttonText: { color: theme.text, fontWeight: '700', fontSize: 13 },
    error: { color: theme.textMuted, fontSize: 13, lineHeight: 20 },
  }), [theme]);

  // 추가 답변 이후 동일한 analysisId의 결과가 변경되어도 다시 검색합니다.
  // 이전 집 또는 이전 분석의 업체가 잠시 표시되지 않도록 요청별로 상태를 구분합니다.
  const requestKey = JSON.stringify([
    analysisId,
    homeId ?? null,
    result.recommended_action,
    result.issue_area,
    result.risk_level,
    result.safety_uncertain,
    result.hazards,
    result.tools,
    result.parts,
    result.likely_parts,
    result.purchase_search ?? [],
    result.service_search ?? [],
  ]);
  const [state, setState] = useState<NearbyState | null>(null);

  useEffect(() => {
    if (!homeId || !shouldLoadPlaces) {
      setState(null);
      return;
    }

    let active = true;
    setState({ requestKey, places: [], busy: true, error: '' });

    void supabase.functions.invoke('nearby-as-places', {
      body: analysisId ? { analysis_id: analysisId, home_id: homeId }
        : { policy_hazards: result.hazards, home_id: homeId },
    })
      .then(({ data, error: invokeError }) => {
        if (!active) return;
        if (invokeError || data?.error) {
          setState({
            requestKey,
            places: [],
            busy: false,
            error: data?.code === 'HOME_LOCATION_MISSING'
              ? '집 위치를 등록하면 주변 판매점과 수리 업체를 찾을 수 있어요.'
              : '주변 업체를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.',
          });
          return;
        }

        const internal: NearbyPlace[] = (Array.isArray(data?.internal) ? data.internal : [])
          .map((item: NearbyPlace) => ({ ...item, internal: true }));
        const external: NearbyPlace[] = (Array.isArray(data?.external) ? data.external : [])
          .map((item: NearbyPlace) => ({ ...item, internal: false }));

        setState({
          requestKey,
          places: [...internal, ...external],
          serviceRadius: typeof data?.service_radius_m === 'number' ? data.service_radius_m : undefined,
          busy: false,
          error: typeof data?.warning === 'string' ? data.warning : '',
        });
      })
      .catch(() => {
        if (active) {
          setState({ requestKey, places: [], busy: false, error: '주변 업체를 불러오지 못했습니다.' });
        }
      });

    return () => { active = false; };
  }, [analysisId, homeId, shouldLoadPlaces, requestKey, result.hazards]);

  if (!shouldLoadPlaces) return null;

  if (!homeId) {
    return (
      <Text style={styles.help}>
        {shouldShowSupplies
          ? '집을 선택하면 필요한 물품의 주변 판매점과 수리 업체를 안내해 드려요.'
          : '집을 선택하면 가까운 수리 업체를 안내해 드려요.'}
      </Text>
    );
  }

  if (!state || state.requestKey !== requestKey || state.busy) {
    return (
      <View style={styles.root}>
        <ActivityIndicator color={theme.primary} />
        <Text style={styles.help}>
          {shouldShowSupplies
            ? '집 주변의 판매점과 수리 업체를 찾고 있어요...'
            : '집 주변의 수리 업체를 찾고 있어요...'}
        </Text>
      </View>
    );
  }

  const { places, error } = state;
  const supplies = shouldShowSupplies ? selectVisiblePlaces(places, 'supplies') : [];
  const services = shouldShowServices ? selectVisiblePlaces(places, 'service') : [];

  const openDirections = (place: NearbyPlace) => Linking.openURL(
    `https://map.kakao.com/link/to/${encodeURIComponent(place.name)},${place.latitude},${place.longitude}`
  );

  const renderPlace = (place: NearbyPlace, index: number) => {
    const matchedItems = Array.isArray(place.matched_items)
      ? [...new Set(place.matched_items.filter(item => typeof item === 'string' && item.trim()))]
      : [];
    const features = Array.isArray(place.features)
      ? [...new Set(place.features.filter(Boolean))]
      : [];

    return (
      <View key={`${place.kind}-${place.internal ? 'i' : 'e'}-${place.id || place.name}-${index}`} style={styles.card}>
        <View style={styles.top}>
          <Text style={styles.name}>{place.name}</Text>
          {place.distance_m != null ? (
            <Text style={styles.distance}>
              {place.distance_m < 1000 ? `${place.distance_m}m` : `${(place.distance_m / 1000).toFixed(1)}km`}
            </Text>
          ) : null}
        </View>
        <Text style={styles.text}>{place.category}</Text>
        {place.address ? <Text style={styles.text}>{place.address}</Text> : null}
        {place.intro ? <Text style={styles.text} numberOfLines={2}>{place.intro}</Text> : null}

        {place.kind === 'supplies' && matchedItems.length > 0 ? (
          <View style={{ gap: 2 }}>
            <Text style={styles.itemLabel}>구매 관련 물품</Text>
            <Text style={styles.text}>{matchedItems.join(' · ')}</Text>
            <Text style={styles.help}>판매 품목 및 재고는 방문 전에 확인해 주세요.</Text>
          </View>
        ) : null}

        {features.length > 0 ? (
          <View style={styles.features}>
            {features.map(feature => <Text key={feature} style={styles.feature}>{feature}</Text>)}
          </View>
        ) : null}
        <View style={styles.actions}>
          <TouchableOpacity style={styles.button} onPress={() => void openDirections(place)}>
            <Ionicons name="navigate-outline" size={17} color={theme.text} />
            <Text style={styles.buttonText}>길찾기</Text>
          </TouchableOpacity>
          {place.phone ? (
            <TouchableOpacity style={styles.button} onPress={() => void Linking.openURL(`tel:${place.phone!.replace(/[^0-9+]/g, '')}`)}>
              <Ionicons name="call-outline" size={17} color={theme.text} />
              <Text style={styles.buttonText}>전화</Text>
            </TouchableOpacity>
          ) : null}
          {onSelectService && place.kind === 'service' && place.internal && place.verified && place.accepts_inquiries && place.id ? (
            <TouchableOpacity style={styles.button} accessibilityRole="button"
              onPress={() => onSelectService({ id: place.id!, name: place.name })}>
              <Ionicons name="chatbubble-outline" size={17} color={theme.primary} />
              <Text style={[styles.buttonText, { color: theme.primary }]}>이 업체로 A/S 문의</Text>
            </TouchableOpacity>
          ) : null}
          {place.internal && place.id ? (
            <TouchableOpacity style={styles.button} onPress={() => router.push(`/store/${place.id}` as any)}>
              <Ionicons name="storefront-outline" size={17} color={theme.text} />
              <Text style={styles.buttonText}>가게 보기</Text>
            </TouchableOpacity>
          ) : place.place_url ? (
            <TouchableOpacity style={styles.button} onPress={() => void Linking.openURL(place.place_url!)}>
              <Text style={styles.buttonText}>상세보기</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>
    );
  };

  return (
    <View style={styles.root}>
      {error ? <Text style={styles.error}>{error}</Text> : null}

      {shouldShowSupplies ? (
        <View style={styles.section}>
          <Text style={styles.heading}>필요한 물품을 살 수 있는 곳</Text>
          <Text style={styles.help}>
            {isSelfRepair
              ? '필요한 물품을 판매할 가능성이 있는 가까운 매장을 안내합니다.'
              : '교체 필요 여부와 호환 규격을 전문가에게 확인한 후 구매해 주세요.'}
          </Text>
          {supplies.length ? supplies.map(renderPlace) : error ? null : (
            <Text style={styles.help}>가까운 판매점을 찾지 못했습니다.</Text>
          )}
        </View>
      ) : null}

      {shouldShowServices ? (
        <View style={styles.section}>
          <Text style={styles.heading}>주변 수리 업체{state.serviceRadius ? ' · ' + state.serviceRadius / 1000 + 'km 이내' : ''}</Text>
          <Text style={styles.help}>
            {isSelfRepair
              ? '직접 수리가 어렵다면 관련 수리 업체에 문의할 수 있어요.'
              : '현재 증상과 관련된 수리 업체에 실제 작업 가능 여부를 문의해 주세요.'}
          </Text>
          {services.length ? services.map(renderPlace) : error ? null : (
            <Text style={styles.help}>가까운 수리 업체를 찾지 못했습니다.</Text>
          )}
        </View>
      ) : null}

      <Text style={styles.help}>
        업체 정보는 앱의 실제 가게 데이터와 Kakao 지역검색 결과이며, AI가 가게 이름이나 영업 정보를 생성하지 않습니다.
        거리는 등록한 집 기준 직선거리입니다. 실제 판매 여부와 재고, 수리 가능 여부는 업체에 확인해 주세요.
      </Text>
    </View>
  );
}

// 관리자 콘솔: 신고/공지/가게인증/구독/지역광고 같은 운영자 전용 기능을 한 화면에서 처리한다.
// 서버 권한 검증은 Supabase RPC/RLS가 최종 기준이고, 이 화면의 분기는 UX용이다.
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AttachmentGallery from '../components/AttachmentGallery';
import InquiryAsAnalysis from '../components/InquiryAsAnalysis';
import { getEstimateNotificationRoute, normalizeEstimateRequestId } from '../lib/estimateNotificationRoute';
import { deleteAdminEstimateRequest } from '../lib/adminAsAiHistory';
import { getStoreCategoryLabel } from '../lib/storeCategories';
import { supabase } from '../lib/supabase';

type AdminTab =
  | 'overview'
  | 'notices'
  | 'events'
  | 'reports'
  | 'users'
  | 'listings'
  | 'stores'
  | 'estimates'
  | 'security';

type AdminViewMode = 'grid' | 'list';
type DateFilter = 'all' | 'today' | '7days' | '30days';
type RestrictionOption = '1' | '3' | '7' | '14' | '30' | '90' | '180' | '365' | 'permanent';

type AdminViewModes = {
  reports: AdminViewMode;
  users: AdminViewMode;
  listings: AdminViewMode;
};

type NoticeItem = {
  id: number;
  title: string;
  content: string;
  is_published: boolean | null;
  created_at: string;
};

type EventItem = {
  id: number;
  title: string;
  summary: string | null;
  content: string;
  image_url: string | null;
  is_published: boolean | null;
  starts_at: string | null;
  ends_at: string | null;
  sort_order: number | null;
  created_at: string;
  updated_at: string | null;
};

type ReportItem = {
  id: number;
  reporter_id: string;
  target_user_id: string;
  reason: string;
  content: string | null;
  status: string | null;
  created_at: string;
};

type AdminUser = {
  id: string;
  email: string | null;
  display_name: string | null;
  user_type: string | null;
  business_number: string | null;
  business_verified: boolean | null;
  store_verification_status: string | null;
  status: string | null;
  role: string | null;
  reports_count: number | null;
  can_start_chat: boolean | null;
  can_create_listing: boolean | null;
  restricted_until: string | null;
  restriction_reason: string | null;
  store_subscription_plan?: string | null;
  store_subscription_status?: string | null;
  store_subscription_expires_at?: string | null;
  store_local_ad_active?: boolean | null;
};

type StoreSubscriptionAdminRow = {
  user_id: string;
  plan: string | null;
  status: string | null;
  expires_at: string | null;
};

type StoreLocalAdAdminRow = {
  store_user_id: string;
  status: string | null;
  expires_at: string | null;
};

type AdminListing = {
  id: number;
  title: string;
  price_text: string | null;
  status: string | null;
  author_id: string;
  created_at: string;
  admin_deleted_at: string | null;
  admin_delete_scheduled_at: string | null;
  admin_delete_previous_status: string | null;
  profiles?:
    | {
        display_name: string | null;
        email: string | null;
      }
    | {
        display_name: string | null;
        email: string | null;
      }[]
    | null;
};

type StoreVerificationStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'needs_more_info'
  | 'canceled';

type StoreVerificationRequest = {
  id: number;
  user_id: string;
  business_number: string;
  store_name: string;
  representative_name: string | null;
  phone: string;
  store_address: string | null;
  store_latitude: number | null;
  store_longitude: number | null;
  document_path: string;
  document_mime_type: string | null;
  status: StoreVerificationStatus;
  admin_note: string | null;
  reviewed_at: string | null;
  created_at: string;
  profiles?:
    | {
        display_name: string | null;
        email: string | null;
      }
    | {
        display_name: string | null;
        email: string | null;
      }[]
    | null;
};

type AdminEstimateRequest = {
  id: number;
  ai_analysis_id: string | null;
  user_id: string | null;
  category: string;
  applicant_name: string | null;
  applicant_phone: string | null;
  region: string | null;
  address: string | null;
  title: string;
  description: string | null;
  estimate_request_images: { image_path: string; sort_order: number | null }[];
  status: string | null;
  routing_status: string | null;
  fallback_destination: string | null;
  preferred_store_user_id: string | null;
  assigned_store_user_id: string | null;
  created_at: string;
};

type AdminAuthActivityLog = {
  id: number;
  user_id: string;
  event_type: string;
  ip_address: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  timezone: string | null;
  platform: string | null;
  app_version: string | null;
  device_name: string | null;
  os_name: string | null;
  os_version: string | null;
  user_agent: string | null;
  created_at: string;
};

type VerifiedStoreOption = {
  id: string;
  display_name: string | null;
  store_category: string | null;
  store_address: string | null;
};

const RESTRICTION_OPTIONS: { value: RestrictionOption; label: string }[] = [
  { value: '1', label: '1일' },
  { value: '3', label: '3일' },
  { value: '7', label: '7일' },
  { value: '14', label: '14일' },
  { value: '30', label: '30일' },
  { value: '90', label: '90일' },
  { value: '180', label: '180일' },
  { value: '365', label: '365일' },
  { value: 'permanent', label: '영구정지' },
];

function showAdminAlert(title: string, message = '') {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    window.alert(message ? `${title}\n${message}` : title);
    return;
  }

  Alert.alert(title, message);
}

async function confirmAdminAction(title: string, message: string) {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    return window.confirm(`${title}\n${message}`);
  }

  return new Promise<boolean>((resolve) => {
    Alert.alert(title, message, [
      { text: '취소', style: 'cancel', onPress: () => resolve(false) },
      { text: '확인', style: 'destructive', onPress: () => resolve(true) },
    ]);
  });
}

function getListingAuthorText(item: AdminListing) {
  const profile = Array.isArray(item.profiles) ? item.profiles[0] : item.profiles;
  return profile?.display_name || profile?.email || item.author_id;
}

function getStoreRequestUserText(item: StoreVerificationRequest) {
  const profile = Array.isArray(item.profiles) ? item.profiles[0] : item.profiles;
  return profile?.display_name || profile?.email || item.user_id;
}

function getStoreRequestStatusLabel(status: StoreVerificationStatus) {
  if (status === 'pending') return '대기';
  if (status === 'approved') return '승인';
  if (status === 'rejected') return '반려';
  if (status === 'needs_more_info') return '보완요청';
  return '취소';
}

function isUserRestricted(item: AdminUser) {
  return (
    item.status === 'suspended' ||
    item.status === 'blocked' ||
    item.can_start_chat === false ||
    item.can_create_listing === false
  );
}

function isDeletionPendingUser(item: AdminUser) {
  return item.status === 'deletion_pending';
}

function isVerifiedStoreUser(item: AdminUser) {
  return item.user_type === 'store' && !!item.business_verified;
}

function isLocalAdStoreUser(item: AdminUser) {
  return isVerifiedStoreUser(item) && item.store_local_ad_active === true;
}

function getStorePlanLabel(plan?: string | null) {
  if (plan === 'premium') return '프리미엄';
  if (plan === 'basic') return '베이직';
  if (plan === 'partner') return '파트너';
  return '무료';
}

function getUserStatusLabel(item: AdminUser) {
  if (isDeletionPendingUser(item)) return '탈퇴 대기';
  if (isUserRestricted(item)) return '이용 제한';
  return '정상';
}

function getRestrictionOptionLabel(value: RestrictionOption) {
  return RESTRICTION_OPTIONS.find((item) => item.value === value)?.label || '1일';
}

function getRestrictionUntilLabel(item: AdminUser) {
  if (item.status === 'blocked') return '영구정지';
  if (!item.restricted_until) return '제한 해제 시점 없음';

  const untilText = formatAdminDate(item.restricted_until);
  return untilText ? `${untilText}까지` : '제한 해제 시점 없음';
}

function formatAdminDate(value?: string | null) {
  if (!value) return '';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';

  return date.toLocaleString('ko-KR', {
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatAdminDateOnly(value?: string | null) {
  if (!value) return '';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';

  return date.toLocaleDateString('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

function formatAdminDateInput(value?: string | null) {
  if (!value) return '';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
}

function formatEventPeriod(item: EventItem) {
  const startText = formatAdminDateOnly(item.starts_at);
  const endText = formatAdminDateOnly(item.ends_at);

  if (startText && endText) return `${startText} - ${endText}`;
  if (startText) return `${startText} 시작`;
  if (endText) return `${endText}까지`;
  return '상시';
}

function getEventStatusLabel(item: EventItem) {
  if (!item.is_published) return '비공개';

  const now = Date.now();
  const startsAt = item.starts_at ? new Date(item.starts_at).getTime() : null;
  const endsAt = item.ends_at ? new Date(item.ends_at).getTime() : null;

  if (startsAt && startsAt > now) return '예정';
  if (endsAt && endsAt < now) return '종료';
  return '진행중';
}

function normalizeEventDateInput(value: string, fallbackTime: 'start' | 'end') {
  const trimmed = value.trim();
  if (!trimmed) return null;

  const normalized =
    /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
      ? `${trimmed}T${fallbackTime === 'start' ? '00:00:00' : '23:59:59'}+09:00`
      : trimmed;
  const date = new Date(normalized);

  if (Number.isNaN(date.getTime())) return undefined;

  return date.toISOString();
}

function isWithinDateFilter(createdAt: string, filter: DateFilter) {
  if (filter === 'all') return true;

  const createdDate = new Date(createdAt);
  if (Number.isNaN(createdDate.getTime())) return false;

  const now = new Date();
  const diffMs = now.getTime() - createdDate.getTime();
  const diffDays = diffMs / (1000 * 60 * 60 * 24);

  if (filter === 'today') {
    return createdDate.toDateString() === now.toDateString();
  }

  if (filter === '7days') return diffDays <= 7;
  if (filter === '30days') return diffDays <= 30;

  return true;
}

function getDateFilterLabel(filter: DateFilter) {
  if (filter === 'today') return '오늘';
  if (filter === '7days') return '최근 7일';
  if (filter === '30days') return '최근 30일';
  return '전체 날짜';
}

function getAuthActivityEventLabel(eventType: string) {
  if (eventType === 'login') return '로그인';
  if (eventType === 'logout') return '로그아웃';
  return eventType;
}

function getAuthActivityLocationText(item: AdminAuthActivityLog) {
  const location = [item.country, item.region, item.city].filter(Boolean).join(' ');
  if (location) return location;

  if (item.latitude != null && item.longitude != null) {
    return `${item.latitude.toFixed(4)}, ${item.longitude.toFixed(4)}`;
  }

  return '위치 정보 없음';
}

function isListingHidden(item: AdminListing) {
  return item.status === 'hidden';
}

function isListingDeletePending(item: AdminListing) {
  return item.status === 'delete_pending';
}

function canCancelListingDelete(item: AdminListing) {
  if (!isListingDeletePending(item) || !item.admin_delete_scheduled_at) return false;
  return new Date(item.admin_delete_scheduled_at).getTime() > Date.now();
}

export default function AdminScreen() {
  const params = useLocalSearchParams<{ tab?: string; requestId?: string }>();
  const targetEstimateId = normalizeEstimateRequestId(params.requestId);
  const [activeTab, setActiveTab] = useState<AdminTab>(
    params.tab === 'estimates' || targetEstimateId ? 'estimates' : 'overview'
  );
  const [loading, setLoading] = useState(true);
  const [unauthorized, setUnauthorized] = useState(false);
  const [adminName, setAdminName] = useState('');

  const [notices, setNotices] = useState<NoticeItem[]>([]);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [listings, setListings] = useState<AdminListing[]>([]);
  const [storeRequests, setStoreRequests] = useState<StoreVerificationRequest[]>([]);
  const [estimateRequests, setEstimateRequests] = useState<AdminEstimateRequest[]>([]);
  const [expandedEstimateId, setExpandedEstimateId] = useState<number | null>(targetEstimateId);
  const [deletingEstimateId, setDeletingEstimateId] = useState<number | null>(null);
  const [verifiedStores, setVerifiedStores] = useState<VerifiedStoreOption[]>([]);
  const [authActivityLogs, setAuthActivityLogs] = useState<AdminAuthActivityLog[]>([]);

  useEffect(() => {
    if (params.tab === 'estimates' || targetEstimateId) setActiveTab('estimates');
    setExpandedEstimateId(targetEstimateId);
  }, [params.tab, targetEstimateId]);

  const [noticeTitle, setNoticeTitle] = useState('');
  const [noticeContent, setNoticeContent] = useState('');
  const [noticePublished, setNoticePublished] = useState(true);
  const [editingEventId, setEditingEventId] = useState<number | null>(null);
  const [eventTitle, setEventTitle] = useState('');
  const [eventSummary, setEventSummary] = useState('');
  const [eventContent, setEventContent] = useState('');
  const [eventImageUrl, setEventImageUrl] = useState('');
  const [eventStartsAt, setEventStartsAt] = useState('');
  const [eventEndsAt, setEventEndsAt] = useState('');
  const [eventSortOrder, setEventSortOrder] = useState('0');
  const [eventPublished, setEventPublished] = useState(true);

  const [viewModes, setViewModes] = useState<AdminViewModes>({
  reports: 'grid',
  users: 'grid',
  listings: 'grid',
});

const [reportDateFilter, setReportDateFilter] = useState<DateFilter>('all');
const [reportReasonFilter, setReportReasonFilter] = useState('all');
const [reportStatusFilter, setReportStatusFilter] = useState('all');
const [reportIdKeyword, setReportIdKeyword] = useState('');

const [userKeyword, setUserKeyword] = useState('');
const [userTypeFilter, setUserTypeFilter] = useState('all');
const [listingDateFilter, setListingDateFilter] = useState<DateFilter>('all');
const [listingStatusFilter, setListingStatusFilter] = useState('all');
const [listingKeyword, setListingKeyword] = useState('');
const [storeRequestStatusFilter, setStoreRequestStatusFilter] = useState('pending');
const [storeReviewNotes, setStoreReviewNotes] = useState<Record<number, string>>({});
const [restrictionSelections, setRestrictionSelections] = useState<Record<string, RestrictionOption>>({});
const [cleanupRunning, setCleanupRunning] = useState(false);

const toggleViewMode = (tab: keyof AdminViewModes) => {
  setViewModes((prev) => ({
    ...prev,
    [tab]: prev[tab] === 'grid' ? 'list' : 'grid',
  }));
};

const goToListingDetail = (listingId: number) => {
  router.push(`/(tabs)/home/post/${listingId}` as any);
};

  const runExpiredListingCleanup = useCallback(async (showResult = false) => {
    if (showResult) setCleanupRunning(true);

    try {
      const { data, error } = await supabase.rpc('admin_permanently_delete_expired_listings');

      if (error) {
        if (showResult) {
          showAdminAlert(
            '만료 삭제 정리 실패',
            error.message.includes('function')
              ? '새 Supabase 마이그레이션을 먼저 적용해 주세요.'
              : error.message
          );
        } else {        }
        return 0;
      }

      const deletedCount = Number(data || 0);

      if (showResult) {
        showAdminAlert(
          '만료 삭제 정리',
          deletedCount > 0
            ? `${deletedCount}개 게시글을 영구 삭제했습니다.`
            : '영구 삭제할 만료 게시글이 없습니다.'
        );
      }

      return deletedCount;
    } finally {
      if (showResult) setCleanupRunning(false);
    }
  }, []);

  const refreshExpiredUserRestrictions = useCallback(async () => {
    const { error } = await supabase.rpc('admin_refresh_expired_user_restrictions');  }, []);

  const loadAdminData = useCallback(async () => {
    await Promise.all([
      runExpiredListingCleanup(false),
      refreshExpiredUserRestrictions(),
    ]);
    const authActivityRetentionStart = new Date(
      Date.now() - 90 * 24 * 60 * 60 * 1000
    ).toISOString();

    // 알림에서 연 문의는 최근 80건 밖의 오래된 문의도 ID로 직접 조회한다.
    let estimateQuery = supabase
      .from('estimate_requests')
      .select('id, ai_analysis_id, user_id, category, applicant_name, applicant_phone, region, address, title, description, status, routing_status, fallback_destination, preferred_store_user_id, assigned_store_user_id, created_at, estimate_request_images(image_path, sort_order)');
    if (targetEstimateId) estimateQuery = estimateQuery.eq('id', targetEstimateId);

    const [
      noticeResult,
      eventResult,
      reportResult,
      userResult,
      listingResult,
      storeRequestResult,
      estimateRequestResult,
      verifiedStoreResult,
      authActivityResult,
    ] = await Promise.all([
      supabase
        .from('notices')
        .select('id, title, content, is_published, created_at')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('support_events')
        .select('id, title, summary, content, image_url, is_published, starts_at, ends_at, sort_order, created_at, updated_at')
        .order('sort_order', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(80),
      supabase
        .from('reports')
        .select('id, reporter_id, target_user_id, reason, content, status, created_at')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('profiles')
        .select(
          'id, email, display_name, user_type, business_number, business_verified, store_verification_status, status, role, reports_count, can_start_chat, can_create_listing, restricted_until, restriction_reason'
        )
        .order('reports_count', { ascending: false })
        .limit(80),
      supabase
        .from('listings')
        .select(
          `
          id,
          title,
          price_text,
          status,
          author_id,
          created_at,
          admin_deleted_at,
          admin_delete_scheduled_at,
          admin_delete_previous_status,
          profiles!listings_author_id_fkey (
            display_name,
            email
          )
        `
        )
        .order('created_at', { ascending: false })
        .limit(80),
      supabase
        .from('store_verification_requests')
        .select(
          `
          id,
          user_id,
          business_number,
          store_name,
          representative_name,
          phone,
          store_address,
          store_latitude,
          store_longitude,
          document_path,
          status,
          admin_note,
          reviewed_at,
          created_at,
          profiles!store_verification_requests_user_id_fkey (
            display_name,
            email
          )
        `
        )
        .order('created_at', { ascending: false })
        .limit(100),
      estimateQuery
        .order('created_at', { ascending: false })
        .limit(80),
      supabase
        .from('profiles')
        .select('id, display_name, store_category, store_address')
        .eq('user_type', 'store')
        .eq('business_verified', true)
        .order('display_name', { ascending: true })
        .limit(80),
      supabase
        .from('auth_activity_logs')
        .select(
          [
            'id',
            'user_id',
            'event_type',
            'ip_address',
            'country',
            'region',
            'city',
            'latitude',
            'longitude',
            'timezone',
            'platform',
            'app_version',
            'device_name',
            'os_name',
            'os_version',
            'user_agent',
            'created_at',
          ].join(', ')
        )
        .gte('created_at', authActivityRetentionStart)
        .order('created_at', { ascending: false })
        .limit(200),
    ]);

    if (noticeResult.error) throw noticeResult.error;
    if (
      eventResult.error &&
      !['42P01', 'PGRST116', 'PGRST200', 'PGRST205'].includes(eventResult.error.code || '')
    ) {
      throw eventResult.error;
    }
    if (reportResult.error) throw reportResult.error;
    if (userResult.error) throw userResult.error;
    if (listingResult.error) throw listingResult.error;
    if (storeRequestResult.error && storeRequestResult.error.code !== 'PGRST205') {
      throw storeRequestResult.error;
    }
    if (estimateRequestResult.error && estimateRequestResult.error.code !== 'PGRST205') {
      throw estimateRequestResult.error;
    }
    if (verifiedStoreResult.error) throw verifiedStoreResult.error;
    if (
      authActivityResult.error &&
      !['42P01', 'PGRST116', 'PGRST200', 'PGRST205'].includes(authActivityResult.error.code || '')
    ) {
      throw authActivityResult.error;
    }

    const rawUsers = (userResult.data || []) as AdminUser[];
    const userIds = rawUsers.map((item) => item.id);
    let subscriptionMap = new Map<string, StoreSubscriptionAdminRow>();
    let localAdMap = new Map<string, StoreLocalAdAdminRow>();

    if (userIds.length > 0) {
      const [subscriptionResult, localAdResult] = await Promise.all([
        supabase
          .from('store_subscriptions')
          .select('user_id, plan, status, expires_at')
          .in('user_id', userIds),
        supabase
          .from('store_local_ads')
          .select('store_user_id, status, expires_at')
          .in('store_user_id', userIds)
          .eq('status', 'active'),
      ]);

      const { data: subscriptionData, error: subscriptionError } = subscriptionResult;

      if (
        subscriptionError &&
        !['42P01', 'PGRST116', 'PGRST200', 'PGRST205'].includes(subscriptionError.code || '')
      ) {      } else {
        subscriptionMap = new Map(
          ((subscriptionData || []) as StoreSubscriptionAdminRow[]).map((item) => [
            item.user_id,
            item,
          ])
        );
      }

      if (
        localAdResult.error &&
        !['42P01', 'PGRST116', 'PGRST200', 'PGRST205'].includes(localAdResult.error.code || '')
      ) {      } else {
        localAdMap = new Map(
          ((localAdResult.data || []) as StoreLocalAdAdminRow[]).map((item) => [
            item.store_user_id,
            item,
          ])
        );
      }
    }

    setNotices((noticeResult.data || []) as NoticeItem[]);
    setEvents(eventResult.error ? [] : ((eventResult.data || []) as EventItem[]));
    setReports((reportResult.data || []) as ReportItem[]);
    setUsers(
      rawUsers.map((item) => {
        const subscription = subscriptionMap.get(item.id);
        const localAd = localAdMap.get(item.id);
        const localAdActive =
          !!localAd &&
          (localAd.expires_at == null || new Date(localAd.expires_at).getTime() > Date.now());
        return {
          ...item,
          store_subscription_plan:
            subscription?.plan || (isVerifiedStoreUser(item) ? 'premium' : 'free'),
          store_subscription_status: subscription?.status || 'active',
          store_subscription_expires_at: subscription?.expires_at || null,
          store_local_ad_active: localAdActive,
        };
      })
    );
    setListings((listingResult.data || []) as AdminListing[]);
    setStoreRequests(
      storeRequestResult.error
        ? []
        : ((storeRequestResult.data || []) as StoreVerificationRequest[])
    );
    setEstimateRequests(
      estimateRequestResult.error
        ? []
        : ((estimateRequestResult.data || []) as AdminEstimateRequest[])
    );
    setVerifiedStores((verifiedStoreResult.data || []) as VerifiedStoreOption[]);
    setAuthActivityLogs(
      authActivityResult.error
        ? []
        : ((authActivityResult.data || []) as unknown as AdminAuthActivityLog[])
    );
  }, [refreshExpiredUserRestrictions, runExpiredListingCleanup, targetEstimateId]);

  const loadAdmin = useCallback(async () => {
    setLoading(true);

    try {
      const { data: authData } = await supabase.auth.getUser();
      const currentUser = authData.user;

      if (!currentUser) {
        const redirect = targetEstimateId || params.tab === 'estimates'
          ? getEstimateNotificationRoute({ targetScreen: 'admin_estimates', estimateRequestId: targetEstimateId ?? undefined })
          : '/admin';
        router.replace(`/login?redirect=${encodeURIComponent(redirect)}` as any);
        return;
      }

      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('display_name, email, role')
        .eq('id', currentUser.id)
        .maybeSingle();

      if (profileError) throw profileError;

      if (profile?.role !== 'admin') {
        setUnauthorized(true);
        return;
      }

      setUnauthorized(false);
      setAdminName(profile.display_name || profile.email || '관리자');
      await loadAdminData();
    } catch (error: any) {      showAdminAlert('관리자 화면', error?.message || '관리자 정보를 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, [loadAdminData, params.tab, targetEstimateId]);

  useFocusEffect(
    useCallback(() => {
      void loadAdmin();
    }, [loadAdmin])
  );

  const createNotice = async () => {
    const title = noticeTitle.trim();
    const content = noticeContent.trim();

    if (!title || !content) {
      showAdminAlert('공지사항', '제목과 내용을 입력해 주세요.');
      return;
    }

    const { error } = await supabase.from('notices').insert({
      title,
      content,
      is_published: noticePublished,
    });

    if (error) {
      showAdminAlert('공지사항 등록 실패', error.message);
      return;
    }

    setNoticeTitle('');
    setNoticeContent('');
    setNoticePublished(true);
    await loadAdminData();
  };

  const toggleNoticePublished = async (notice: NoticeItem) => {
    const { error } = await supabase
      .from('notices')
      .update({ is_published: !notice.is_published })
      .eq('id', notice.id);

    if (error) {
      showAdminAlert('공지사항 변경 실패', error.message);
      return;
    }

    await loadAdminData();
  };

  const deleteNotice = async (notice: NoticeItem) => {
    const ok = await confirmAdminAction('공지사항 삭제', `"${notice.title}" 공지를 삭제할까요?`);
    if (!ok) return;

    const { error } = await supabase.from('notices').delete().eq('id', notice.id);

    if (error) {
      showAdminAlert('공지사항 삭제 실패', error.message);
      return;
    }

    await loadAdminData();
  };

  const resetEventForm = () => {
    setEditingEventId(null);
    setEventTitle('');
    setEventSummary('');
    setEventContent('');
    setEventImageUrl('');
    setEventStartsAt('');
    setEventEndsAt('');
    setEventSortOrder('0');
    setEventPublished(true);
  };

  const saveEvent = async () => {
    const title = eventTitle.trim();
    const content = eventContent.trim();
    const sortOrder = Number(eventSortOrder.trim() || '0');
    const startsAt = normalizeEventDateInput(eventStartsAt, 'start');
    const endsAt = normalizeEventDateInput(eventEndsAt, 'end');

    if (!title || !content) {
      showAdminAlert('이벤트', '제목과 내용을 입력해 주세요.');
      return;
    }

    if (!Number.isFinite(sortOrder)) {
      showAdminAlert('이벤트', '정렬순서는 숫자로 입력해 주세요.');
      return;
    }

    if (startsAt === undefined) {
      showAdminAlert('이벤트', '시작일을 다시 확인해 주세요. 예: 2026-09-09');
      return;
    }

    if (endsAt === undefined) {
      showAdminAlert('이벤트', '종료일을 다시 확인해 주세요. 예: 2026-09-30');
      return;
    }

    if (startsAt && endsAt && new Date(startsAt).getTime() > new Date(endsAt).getTime()) {
      showAdminAlert('이벤트', '종료일은 시작일보다 빠를 수 없습니다.');
      return;
    }

    const payload = {
      title,
      summary: eventSummary.trim() || null,
      content,
      image_url: eventImageUrl.trim() || null,
      is_published: eventPublished,
      starts_at: startsAt,
      ends_at: endsAt,
      sort_order: sortOrder,
    };

    const { error } = editingEventId
      ? await supabase.from('support_events').update(payload).eq('id', editingEventId)
      : await supabase.from('support_events').insert(payload);

    if (error) {
      showAdminAlert(editingEventId ? '이벤트 수정 실패' : '이벤트 등록 실패', error.message);
      return;
    }

    resetEventForm();
    await loadAdminData();
  };

  const startEditingEvent = (event: EventItem) => {
    setEditingEventId(event.id);
    setEventTitle(event.title);
    setEventSummary(event.summary || '');
    setEventContent(event.content);
    setEventImageUrl(event.image_url || '');
    setEventStartsAt(formatAdminDateInput(event.starts_at));
    setEventEndsAt(formatAdminDateInput(event.ends_at));
    setEventSortOrder(String(event.sort_order ?? 0));
    setEventPublished(!!event.is_published);
    setActiveTab('events');
  };

  const toggleEventPublished = async (event: EventItem) => {
    const { error } = await supabase
      .from('support_events')
      .update({ is_published: !event.is_published })
      .eq('id', event.id);

    if (error) {
      showAdminAlert('이벤트 공개 변경 실패', error.message);
      return;
    }

    await loadAdminData();
  };

  const deleteEvent = async (event: EventItem) => {
    const ok = await confirmAdminAction('이벤트 삭제', `"${event.title}" 이벤트를 삭제할까요?`);
    if (!ok) return;

    const { error } = await supabase.from('support_events').delete().eq('id', event.id);

    if (error) {
      showAdminAlert('이벤트 삭제 실패', error.message);
      return;
    }

    if (editingEventId === event.id) {
      resetEventForm();
    }

    await loadAdminData();
  };

  const updateReportStatus = async (report: ReportItem, status: 'reviewed' | 'dismissed') => {
    const { error } = await supabase.rpc('admin_update_report_status', {
      p_report_id: report.id,
      p_status: status,
      p_admin_note: null,
    });

    if (error) {
      showAdminAlert('신고 처리 실패', error.message);
      return;
    }

    await loadAdminData();
  };

  const deleteReport = async (report: ReportItem) => {
    const ok = await confirmAdminAction(
      '신고 삭제',
      '이 신고를 삭제하면 대상자의 신고 건수에서도 빠집니다. 삭제할까요?'
    );

    if (!ok) return;

    const { error } = await supabase.rpc('admin_delete_report', {
      p_report_id: report.id,
    });

    if (error) {
      showAdminAlert('신고 삭제 실패', error.message);
      return;
    }

    await loadAdminData();
  };

  const toggleUserSuspended = async (item: AdminUser) => {
    if (isDeletionPendingUser(item)) {
      showAdminAlert('사용자 상태 변경', '탈퇴 대기 중인 계정은 이 화면에서 이용제한을 변경할 수 없습니다.');
      return;
    }

    const restricted = isUserRestricted(item);
    const selectedRestriction = restrictionSelections[item.id] || '1';
    const selectedRestrictionLabel = getRestrictionOptionLabel(selectedRestriction);
    const ok = await confirmAdminAction(
      restricted ? '이용제한 취소' : '사용자 이용 제한',
      `${item.display_name || item.email || item.id} 계정을 ${
        restricted ? '정상 상태로 되돌릴까요?' : `${selectedRestrictionLabel} 동안 이용 제한할까요?`
      }`
    );

    if (!ok) return;

    const rpcName = restricted ? 'admin_clear_user_restriction' : 'admin_set_user_restriction';
    const rpcParams = restricted
      ? { p_user_id: item.id }
      : {
          p_user_id: item.id,
          p_days: selectedRestriction === 'permanent' ? null : Number(selectedRestriction),
          p_permanent: selectedRestriction === 'permanent',
          p_reason: 'admin',
        };

    const { error } = await supabase.rpc(rpcName, rpcParams as any);

    if (error) {
      showAdminAlert(
        '사용자 상태 변경 실패',
        error.message.includes('function')
          ? '새 Supabase 마이그레이션을 먼저 적용해 주세요.'
          : error.message
      );
      return;
    }

    await loadAdminData();
  };

  const revokeStoreVerification = async (item: AdminUser) => {
    if (!isVerifiedStoreUser(item)) {
      showAdminAlert('가게 인증 취소', '가게 인증 완료 계정이 아닙니다.');
      return;
    }

    const ok = await confirmAdminAction(
      '가게 인증 취소',
      `${item.display_name || item.email || item.id} 계정의 가게 인증을 취소할까요?\n인증 뱃지, 가게 전화 공개, 사업자번호가 해제됩니다.`
    );

    if (!ok) return;

    const { error } = await supabase.rpc('admin_revoke_store_verification', {
      p_user_id: item.id,
      p_admin_note: '관리자 사용자 탭에서 가게 인증을 취소했습니다.',
    });

    if (error) {
      showAdminAlert('가게 인증 취소 실패', error.message);
      return;
    }

    await loadAdminData();
  };

  const setStoreSubscriptionPlan = async (
    item: AdminUser,
    nextPlan: 'free' | 'basic' | 'premium'
  ) => {
    if (!isVerifiedStoreUser(item)) {
      showAdminAlert('가게 요금제', '가게 인증 완료 계정에만 요금제를 적용할 수 있습니다.');
      return;
    }

    if (item.store_subscription_plan === nextPlan) return;

    const nextLabel = getStorePlanLabel(nextPlan);
    const ok = await confirmAdminAction(
      '가게 요금제 변경',
      `${item.display_name || item.email || item.id} 계정을 ${nextLabel} 플랜으로 변경할까요?`
    );

    if (!ok) return;

    const { error } = await supabase.rpc('admin_set_store_subscription', {
      p_store_user_id: item.id,
      p_plan: nextPlan,
      p_status: 'active',
      p_expires_at: null,
    });

    if (error) {
      showAdminAlert(
        '가게 요금제 변경 실패',
        error.message.includes('function')
          ? '새 Supabase 마이그레이션을 먼저 적용해 주세요.'
          : error.message
      );
      return;
    }

    await loadAdminData();
  };

  const toggleStoreLocalAd = async (item: AdminUser) => {
    if (!isVerifiedStoreUser(item)) {
      showAdminAlert('지역광고', '가게 인증 완료 계정에만 지역광고를 적용할 수 있습니다.');
      return;
    }

    const enabled = isLocalAdStoreUser(item);
    const ok = await confirmAdminAction(
      enabled ? '지역광고 해제' : '지역광고 적용',
      `${item.display_name || item.email || item.id} 계정의 지역광고를 ${
        enabled ? '해제할까요?' : '적용할까요?'
      }`
    );

    if (!ok) return;

    const { error } = await supabase.rpc('admin_set_store_local_ad', {
      p_store_user_id: item.id,
      p_status: enabled ? 'inactive' : 'active',
      p_region_name: null,
      p_category: null,
      p_expires_at: null,
    });

    if (error) {
      showAdminAlert(
        '지역광고 변경 실패',
        error.message.includes('function')
          ? '새 Supabase 마이그레이션을 먼저 적용해 주세요.'
          : error.message
      );
      return;
    }

    await loadAdminData();
  };

  const toggleListingHidden = async (item: AdminListing) => {
    if (isListingDeletePending(item)) {
      showAdminAlert('게시글 숨김', '삭제 대기 중인 게시글은 숨김 상태를 변경할 수 없습니다.');
      return;
    }

    const nextStatus = isListingHidden(item) ? 'active' : 'hidden';
    const ok = await confirmAdminAction(
      nextStatus === 'hidden' ? '게시글 숨김' : '숨김 취소',
      `"${item.title}" 게시글을 ${nextStatus === 'hidden' ? '숨길까요?' : '다시 보이게 할까요?'}`
    );

    if (!ok) return;

    const { error } = await supabase.rpc('admin_set_listing_status', {
      p_listing_id: item.id,
      p_status: nextStatus,
    });

    if (error) {
      showAdminAlert('게시글 상태 변경 실패', error.message);
      return;
    }

    await loadAdminData();
  };

  const requestListingDelete = async (item: AdminListing) => {
    const ok = await confirmAdminAction(
      '게시글 삭제',
      `"${item.title}" 게시글을 삭제 대기 상태로 변경할까요?\n3일 동안 삭제 취소가 가능합니다.`
    );

    if (!ok) return;

    const { error } = await supabase.rpc('admin_request_listing_delete', {
      p_listing_id: item.id,
    });

    if (error) {
      showAdminAlert(
        '게시글 삭제 실패',
        error.message.includes('function')
          ? 'Supabase SQL 설정이 필요합니다. admin_setup.sql을 실행해 주세요.'
          : error.message
      );
      return;
    }

    await loadAdminData();
  };

  const cancelListingDelete = async (item: AdminListing) => {
    if (!canCancelListingDelete(item)) {
      showAdminAlert('삭제 취소 불가', '삭제 취소 가능 기간 3일이 지났습니다.');
      return;
    }

    const ok = await confirmAdminAction(
      '삭제 취소',
      `"${item.title}" 게시글 삭제를 취소하고 이전 상태로 복구할까요?`
    );

    if (!ok) return;

    const { error } = await supabase.rpc('admin_cancel_listing_delete', {
      p_listing_id: item.id,
    });

    if (error) {
      showAdminAlert(
        '삭제 취소 실패',
        error.message.includes('period')
          ? '삭제 취소 가능 기간 3일이 지났습니다.'
          : error.message
      );
      return;
    }

    await loadAdminData();
  };

  const cleanupExpiredListingDeletes = async () => {
    const deletedCount = await runExpiredListingCleanup(true);
    if (deletedCount > 0) {
      await loadAdminData();
    }
  };

  const openStoreVerificationDocument = async (item: StoreVerificationRequest) => {
    if (!item.document_path) {
      showAdminAlert('제출 서류', '제출된 사업자등록증 파일이 없습니다.');
      return;
    }

    const { data, error } = await supabase.storage
      .from('store-verification-docs')
      .createSignedUrl(item.document_path, 60 * 5);

    if (error || !data?.signedUrl) {
      showAdminAlert('제출 서류 열기 실패', error?.message || '파일 URL을 만들지 못했습니다.');
      return;
    }

    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    const canOpen = await Linking.canOpenURL(data.signedUrl);
    if (!canOpen) {
      showAdminAlert('제출 서류', '이 기기에서 파일을 열 수 없습니다.');
      return;
    }

    await Linking.openURL(data.signedUrl);
  };

  const reviewStoreVerificationRequest = async (
    item: StoreVerificationRequest,
    status: 'approved' | 'rejected' | 'needs_more_info'
  ) => {
    const note = storeReviewNotes[item.id]?.trim() || null;
    const actionLabel =
      status === 'approved' ? '승인' : status === 'rejected' ? '반려' : '보완요청';
    const ok = await confirmAdminAction(
      `가게 인증 ${actionLabel}`,
      `"${item.store_name}" 신청을 ${actionLabel} 처리할까요?`
    );

    if (!ok) return;

    const { error } = await supabase.rpc('admin_review_store_verification_request', {
      p_request_id: item.id,
      p_status: status,
      p_admin_note: note,
    });

    if (error) {
      showAdminAlert('가게 인증 처리 실패', error.message);
      return;
    }

    setStoreReviewNotes((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    await loadAdminData();
  };

  const assignEstimateRequest = async (
    item: AdminEstimateRequest,
    storeId: string | null
  ) => {
    const targetStore = verifiedStores.find((store) => store.id === storeId);
    const ok = await confirmAdminAction(
      storeId ? '견적문의 가게 배정' : '견적문의 배정 해제',
      storeId
        ? `"${item.title}" 문의를 "${targetStore?.display_name || storeId}" 가게에 배정할까요?`
        : `"${item.title}" 문의를 관리자 배정 대기로 되돌릴까요?`
    );

    if (!ok) return;

    const { error } = await supabase
      .from('estimate_requests')
      .update({
        assigned_store_user_id: storeId,
        routing_status: storeId ? 'admin_assigned' : 'admin_pending',
        fallback_destination: storeId ? 'selected_store' : 'designwish',
        updated_at: new Date().toISOString(),
      })
      .eq('id', item.id);

    if (error) {
      showAdminAlert('견적문의 배정 실패', error.message);
      return;
    }

    await loadAdminData();
  };

  const deleteEstimateRequest = async (item: AdminEstimateRequest) => {
    if (deletingEstimateId === item.id) return;
    const ok = await confirmAdminAction(
      '문의·견적 신청 삭제',
      `#${item.id} “${item.title}” 신청과 첨부파일을 영구 삭제할까요? 이미 견적서나 현장으로 전환됐다면 해당 연결 데이터도 함께 삭제될 수 있습니다.`
    );
    if (!ok) return;
    setDeletingEstimateId(item.id);
    try {
      await deleteAdminEstimateRequest(item.id);
      setEstimateRequests(previous => previous.filter(request => request.id !== item.id));
      if (expandedEstimateId === item.id) setExpandedEstimateId(null);
      showAdminAlert('삭제 완료', '문의·견적 신청을 삭제했습니다.');
    } catch (error: any) {
      showAdminAlert('문의·견적 신청 삭제 실패', error?.message || '삭제하지 못했습니다.');
    } finally { setDeletingEstimateId(null); }
  };

  const reportReasons = useMemo(() => {
  return Array.from(new Set(reports.map((item) => item.reason).filter(Boolean)));
}, [reports]);

const listingStatuses = useMemo(() => {
  return Array.from(new Set(listings.map((item) => item.status || 'active')));
}, [listings]);

const filteredReports = useMemo(() => {
  const keyword = reportIdKeyword.trim().toLowerCase();

  return reports.filter((item) => {
    const status = item.status || 'pending';

    const matchesDate = isWithinDateFilter(item.created_at, reportDateFilter);
    const matchesReason = reportReasonFilter === 'all' || item.reason === reportReasonFilter;
    const matchesStatus = reportStatusFilter === 'all' || status === reportStatusFilter;

    const matchesKeyword =
      !keyword ||
      String(item.id).includes(keyword) ||
      item.reporter_id.toLowerCase().includes(keyword) ||
      item.target_user_id.toLowerCase().includes(keyword) ||
      item.reason.toLowerCase().includes(keyword);

    return matchesDate && matchesReason && matchesStatus && matchesKeyword;
  });
}, [reports, reportDateFilter, reportReasonFilter, reportStatusFilter, reportIdKeyword]);

const filteredUsers = useMemo(() => {
  const keyword = userKeyword.trim().toLowerCase();

  return users.filter((item) => {
    const matchesType =
      userTypeFilter === 'all' ||
      (userTypeFilter === 'personal' && !isVerifiedStoreUser(item)) ||
      (userTypeFilter === 'store' && item.user_type === 'store') ||
      (userTypeFilter === 'verified_store' && isVerifiedStoreUser(item));

    if (!matchesType) return false;

    if (!keyword) return true;

    return (
      item.id.toLowerCase().includes(keyword) ||
      (item.email || '').toLowerCase().includes(keyword) ||
      (item.display_name || '').toLowerCase().includes(keyword) ||
      (item.user_type || '').toLowerCase().includes(keyword) ||
      (item.business_number || '').toLowerCase().includes(keyword) ||
      (item.status || '').toLowerCase().includes(keyword)
    );
  });
}, [users, userKeyword, userTypeFilter]);

const filteredListings = useMemo(() => {
  const keyword = listingKeyword.trim().toLowerCase();

  return listings.filter((item) => {
    const status = item.status || 'active';

    const matchesDate = isWithinDateFilter(item.created_at, listingDateFilter);
    const matchesStatus = listingStatusFilter === 'all' || status === listingStatusFilter;

    const authorText = getListingAuthorText(item).toLowerCase();

    const matchesKeyword =
      !keyword ||
      String(item.id).includes(keyword) ||
      item.title.toLowerCase().includes(keyword) ||
      item.author_id.toLowerCase().includes(keyword) ||
      authorText.includes(keyword);

    return matchesDate && matchesStatus && matchesKeyword;
  });
}, [listings, listingDateFilter, listingStatusFilter, listingKeyword]);

const filteredStoreRequests = useMemo(() => {
  return storeRequests.filter((item) => {
    return storeRequestStatusFilter === 'all' || item.status === storeRequestStatusFilter;
  });
}, [storeRequests, storeRequestStatusFilter]);

  const stats = [
    { label: '공지', value: notices.length },
    { label: '이벤트', value: events.filter((item) => item.is_published).length },
    { label: '신고', value: reports.filter((item) => item.status !== 'reviewed').length },
    { label: '가게인증', value: storeRequests.filter((item) => item.status === 'pending').length },
    {
      label: '견적문의',
      value: estimateRequests.filter((item) => !item.assigned_store_user_id).length,
    },
    { label: '접속기록', value: authActivityLogs.length },
    { label: '사용자', value: users.length },
    { label: '게시글', value: listings.length },
  ];

  if (loading) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.centerBox}>
          <Text style={styles.loadingText}>관리자 정보를 불러오는 중...</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (unauthorized) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.centerBox}>
          <Text style={styles.title}>접근 권한이 없습니다.</Text>
          <Text style={styles.desc}>관리자 권한이 있는 계정만 사용할 수 있습니다.</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>관리자</Text>
            <Text style={styles.desc}>{adminName}</Text>
          </View>
          <TouchableOpacity style={styles.refreshBtn} onPress={loadAdmin}>
            <Text style={styles.refreshText}>새로고침</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.tabRow}>
          <TouchableOpacity style={styles.tabBtn} accessibilityRole="button" onPress={() => router.push('/admin/as-guides' as any)}>
            <Text style={styles.tabText}>AI 셀프 가이드</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.tabBtn} accessibilityRole="button" onPress={() => router.push('/admin/as-ai-history' as any)}>
            <Text style={styles.tabText}>AI 사용내역</Text>
          </TouchableOpacity>
          {[
            ['overview', '요약'],
            ['notices', '공지'],
            ['events', '이벤트'],
            ['reports', '신고'],
            ['stores', '가게인증'],
            ['estimates', '견적'],
            ['security', '접속기록'],
            ['users', '사용자'],
            ['listings', '게시글'],
          ].map(([key, label]) => (
            <TouchableOpacity
              key={key}
              style={[styles.tabBtn, activeTab === key && styles.tabBtnActive]}
              onPress={() => {
                setActiveTab(key as AdminTab);
                if (targetEstimateId) router.setParams({ tab: key, requestId: undefined });
              }}
            >
              <Text style={[styles.tabText, activeTab === key && styles.tabTextActive]}>
                {label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {activeTab === 'overview' ? (
          <View style={styles.statsGrid}>
            {stats.map((item) => (
              <View key={item.label} style={styles.statCard}>
                <Text style={styles.statValue}>{item.value}</Text>
                <Text style={styles.statLabel}>{item.label}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {activeTab === 'notices' ? (
          <View>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>공지 등록</Text>
              <TextInput
                style={styles.input}
                placeholder="제목"
                value={noticeTitle}
                onChangeText={setNoticeTitle}
              />
              <TextInput
                style={[styles.input, styles.textarea]}
                placeholder="내용"
                value={noticeContent}
                onChangeText={setNoticeContent}
                multiline
                textAlignVertical="top"
              />
              <View style={styles.switchRow}>
                <Text style={styles.itemText}>공개</Text>
                <Switch value={noticePublished} onValueChange={setNoticePublished} />
              </View>
              <TouchableOpacity style={styles.primaryBtn} onPress={createNotice}>
                <Text style={styles.primaryText}>공지 등록</Text>
              </TouchableOpacity>
            </View>

            {notices.map((notice) => (
              <View key={notice.id} style={styles.card}>
                <Text style={styles.cardTitle}>{notice.title}</Text>
                <Text style={styles.desc}>{new Date(notice.created_at).toLocaleString()}</Text>
                <Text style={styles.itemText}>{notice.content}</Text>
                <View style={styles.actionRow}>
                  <TouchableOpacity style={styles.secondaryBtn} onPress={() => toggleNoticePublished(notice)}>
                    <Text style={styles.secondaryText}>
                      {notice.is_published ? '비공개' : '공개'}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.dangerBtn} onPress={() => deleteNotice(notice)}>
                    <Text style={styles.dangerText}>삭제</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}
          </View>
        ) : null}

        {activeTab === 'events' ? (
          <View>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>{editingEventId ? '이벤트 수정' : '이벤트 등록'}</Text>
              <Text style={styles.desc}>
                공개된 이벤트는 내정보 &gt; 고객지원 &gt; 이벤트에서 노출됩니다.
              </Text>
              <TextInput
                style={styles.input}
                placeholder="제목"
                value={eventTitle}
                onChangeText={setEventTitle}
              />
              <TextInput
                style={styles.input}
                placeholder="요약"
                value={eventSummary}
                onChangeText={setEventSummary}
              />
              <TextInput
                style={[styles.input, styles.textarea]}
                placeholder="내용"
                value={eventContent}
                onChangeText={setEventContent}
                multiline
                textAlignVertical="top"
              />
              <TextInput
                style={styles.input}
                placeholder="이미지 URL"
                value={eventImageUrl}
                onChangeText={setEventImageUrl}
                autoCapitalize="none"
                keyboardType="url"
              />
              <TextInput
                style={styles.input}
                placeholder="시작일 예: 2026-09-09"
                value={eventStartsAt}
                onChangeText={setEventStartsAt}
              />
              <TextInput
                style={styles.input}
                placeholder="종료일 예: 2026-09-30"
                value={eventEndsAt}
                onChangeText={setEventEndsAt}
              />
              <TextInput
                style={styles.input}
                placeholder="정렬순서. 숫자가 높을수록 상단"
                value={eventSortOrder}
                onChangeText={setEventSortOrder}
                keyboardType="number-pad"
              />
              <View style={styles.switchRow}>
                <Text style={styles.itemText}>공개</Text>
                <Switch value={eventPublished} onValueChange={setEventPublished} />
              </View>
              <TouchableOpacity style={styles.primaryBtn} onPress={saveEvent}>
                <Text style={styles.primaryText}>{editingEventId ? '이벤트 수정' : '이벤트 등록'}</Text>
              </TouchableOpacity>
              {editingEventId ? (
                <TouchableOpacity style={styles.secondaryBtn} onPress={resetEventForm}>
                  <Text style={styles.secondaryText}>수정 취소</Text>
                </TouchableOpacity>
              ) : null}
            </View>

            {events.map((event) => (
              <View key={event.id} style={styles.card}>
                <Text style={styles.cardTitle}>{event.title}</Text>
                <Text style={styles.desc}>
                  {getEventStatusLabel(event)} · {formatEventPeriod(event)} · 정렬 {event.sort_order ?? 0}
                </Text>
                {event.summary ? <Text style={styles.itemText}>{event.summary}</Text> : null}
                <Text style={styles.metaText} numberOfLines={2}>
                  {event.content}
                </Text>
                {event.image_url ? (
                  <Text style={styles.metaText} numberOfLines={1}>
                    이미지: {event.image_url}
                  </Text>
                ) : null}
                <View style={styles.actionRow}>
                  <TouchableOpacity style={styles.secondaryBtn} onPress={() => startEditingEvent(event)}>
                    <Text style={styles.secondaryText}>수정</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.secondaryBtn} onPress={() => toggleEventPublished(event)}>
                    <Text style={styles.secondaryText}>{event.is_published ? '비공개' : '공개'}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.dangerBtn} onPress={() => deleteEvent(event)}>
                    <Text style={styles.dangerText}>삭제</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}
          </View>
        ) : null}

        {activeTab === 'reports' ? (
  <View>
    <View style={styles.toolCard}>
      <View style={styles.toolHeader}>
        <Text style={styles.toolTitle}>신고 목록 {filteredReports.length}건</Text>

        <TouchableOpacity style={styles.viewToggleBtn} onPress={() => toggleViewMode('reports')}>
          <Text style={styles.viewToggleText}>
            {viewModes.reports === 'grid' ? '한줄 보기' : '바둑판 보기'}
          </Text>
        </TouchableOpacity>
      </View>

      <TextInput
        style={styles.searchInput}
        placeholder="신고 ID, 신고자 ID, 대상자 ID, 항목 검색"
        value={reportIdKeyword}
        onChangeText={setReportIdKeyword}
      />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {(['all', 'today', '7days', '30days'] as DateFilter[]).map((item) => (
          <TouchableOpacity
            key={item}
            style={[styles.filterChip, reportDateFilter === item && styles.filterChipActive]}
            onPress={() => setReportDateFilter(item)}
          >
            <Text style={[styles.filterChipText, reportDateFilter === item && styles.filterChipTextActive]}>
              {getDateFilterLabel(item)}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {['all', ...reportReasons].map((reason) => (
          <TouchableOpacity
            key={reason}
            style={[styles.filterChip, reportReasonFilter === reason && styles.filterChipActive]}
            onPress={() => setReportReasonFilter(reason)}
          >
            <Text style={[styles.filterChipText, reportReasonFilter === reason && styles.filterChipTextActive]}>
              {reason === 'all' ? '전체 항목' : reason}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {['all', 'pending', 'reviewed', 'dismissed'].map((status) => (
          <TouchableOpacity
            key={status}
            style={[styles.filterChip, reportStatusFilter === status && styles.filterChipActive]}
            onPress={() => setReportStatusFilter(status)}
          >
            <Text style={[styles.filterChipText, reportStatusFilter === status && styles.filterChipTextActive]}>
              {status === 'all'
                ? '전체 상태'
                : status === 'pending'
                ? '대기'
                : status === 'reviewed'
                ? '처리완료'
                : '기각'}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
    </View>

    <View style={viewModes.reports === 'grid' ? styles.gridWrap : styles.listWrap}>
      {filteredReports.map((report) => (
        <View
          key={report.id}
          style={[
            styles.card,
            viewModes.reports === 'grid' ? styles.gridCard : styles.listCard,
          ]}
        >
          <Text style={styles.cardTitle}>{report.reason}</Text>
          <Text style={styles.desc}>
            #{report.id} · 상태 {report.status || 'pending'} · {new Date(report.created_at).toLocaleString()}
          </Text>
          <Text style={styles.itemText}>{report.content || '내용 없음'}</Text>
          <Text style={styles.metaText}>신고자: {report.reporter_id}</Text>
          <Text style={styles.metaText}>대상자: {report.target_user_id}</Text>

          <View style={styles.actionRow}>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => updateReportStatus(report, 'reviewed')}>
              <Text style={styles.secondaryText}>확인</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => updateReportStatus(report, 'dismissed')}>
              <Text style={styles.secondaryText}>기각</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.dangerBtn} onPress={() => deleteReport(report)}>
              <Text style={styles.dangerText}>삭제</Text>
            </TouchableOpacity>
          </View>
        </View>
      ))}
    </View>
  </View>
) : null}

        {activeTab === 'stores' ? (
  <View>
    <View style={styles.toolCard}>
      <Text style={styles.toolTitle}>가게 인증 신청 {filteredStoreRequests.length}건</Text>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {['all', 'pending', 'needs_more_info', 'approved', 'rejected', 'canceled'].map((status) => (
          <TouchableOpacity
            key={status}
            style={[styles.filterChip, storeRequestStatusFilter === status && styles.filterChipActive]}
            onPress={() => setStoreRequestStatusFilter(status)}
          >
            <Text style={[styles.filterChipText, storeRequestStatusFilter === status && styles.filterChipTextActive]}>
              {status === 'all'
                ? '전체'
                : getStoreRequestStatusLabel(status as StoreVerificationStatus)}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
    </View>

    {filteredStoreRequests.map((item) => (
      <View key={item.id} style={styles.card}>
        <Text style={styles.cardTitle}>{item.store_name}</Text>
        <Text style={styles.desc}>
          #{item.id} · {getStoreRequestStatusLabel(item.status)} · {new Date(item.created_at).toLocaleString()}
        </Text>
        <Text style={styles.metaText}>신청자: {getStoreRequestUserText(item)}</Text>
        <Text style={styles.metaText}>신청자 ID: {item.user_id}</Text>
        <Text style={styles.metaText}>사업자등록번호: {item.business_number}</Text>
        <Text style={styles.metaText}>대표자명: {item.representative_name || '-'}</Text>
        <Text style={styles.metaText}>대표 전화번호: {item.phone}</Text>
        <Text style={styles.metaText}>주소: {item.store_address || '-'}</Text>
        <Text style={styles.metaText}>
          제출 서류:{' '}
          {item.document_mime_type === 'application/pdf' ||
          item.document_path.toLowerCase().endsWith('.pdf')
            ? 'PDF'
            : '이미지'}
        </Text>
        {item.store_latitude != null && item.store_longitude != null ? (
          <Text style={styles.metaText}>
            위치: {item.store_latitude.toFixed(6)}, {item.store_longitude.toFixed(6)}
          </Text>
        ) : null}
        {item.admin_note ? (
          <Text style={styles.noteText}>검수 메모: {item.admin_note}</Text>
        ) : null}

        <TouchableOpacity
          style={styles.secondaryBtn}
          onPress={() => openStoreVerificationDocument(item)}
        >
          <Text style={styles.secondaryText}>사업자등록증 보기</Text>
        </TouchableOpacity>

        {item.status === 'pending' || item.status === 'needs_more_info' ? (
          <>
            <TextInput
              style={styles.input}
              placeholder="반려 또는 보완요청 사유"
              value={storeReviewNotes[item.id] || ''}
              onChangeText={(text) =>
                setStoreReviewNotes((prev) => ({
                  ...prev,
                  [item.id]: text,
                }))
              }
              multiline
            />

            <View style={styles.actionRow}>
              <TouchableOpacity
                style={styles.approveBtn}
                onPress={() => reviewStoreVerificationRequest(item, 'approved')}
              >
                <Text style={styles.approveText}>승인</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.secondaryBtn}
                onPress={() => reviewStoreVerificationRequest(item, 'needs_more_info')}
              >
                <Text style={styles.secondaryText}>보완요청</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.dangerBtn}
                onPress={() => reviewStoreVerificationRequest(item, 'rejected')}
              >
                <Text style={styles.dangerText}>반려</Text>
              </TouchableOpacity>
            </View>
          </>
        ) : null}
      </View>
    ))}
  </View>
) : null}

        {activeTab === 'estimates' ? (
  <View>
    <View style={styles.toolCard}>
      <Text style={styles.toolTitle}>{targetEstimateId ? `견적문의 #${targetEstimateId}` : `견적문의 ${estimateRequests.length}건`}</Text>
      <Text style={styles.desc}>
        가게 미선택 문의는 디자인위쇼 접수 상태이며, 아래에서 인증 가게로 배정할 수 있습니다.
      </Text>
      {targetEstimateId ? (
        <TouchableOpacity
          style={styles.secondaryBtn}
          onPress={() => router.setParams({ tab: 'estimates', requestId: undefined })}
        >
          <Text style={styles.secondaryText}>전체 문의 보기</Text>
        </TouchableOpacity>
      ) : null}
    </View>

    {estimateRequests.length === 0 ? (
      <Text style={styles.desc}>
        {targetEstimateId ? '해당 문의가 삭제되었거나 조회할 수 없습니다.' : '접수된 견적문의가 없습니다.'}
      </Text>
    ) : null}

    {estimateRequests.map((item) => {
      const assignedStoreId = item.assigned_store_user_id || item.preferred_store_user_id;
      const assignedStore = verifiedStores.find((store) => store.id === assignedStoreId);

      return (
        <View key={item.id} style={styles.card}>
          <Text style={styles.cardTitle}>{item.title}</Text>
          <Text style={styles.desc}>
            #{item.id} · {item.category} · {new Date(item.created_at).toLocaleString()}
          </Text>
          <Text style={styles.metaText}>지역: {[item.region, item.address].filter(Boolean).join(' ') || '-'}</Text>
          <Text style={styles.metaText}>
            문의자: {item.applicant_name || item.user_id || '-'} · {item.applicant_phone || '전화번호 미입력'}
          </Text>
          <Text style={styles.metaText}>
            배정 상태: {assignedStore ? assignedStore.display_name || assignedStore.id : '관리자 배정 대기 / 디자인위쇼'}
          </Text>
          <Text style={styles.metaText}>
            라우팅: {item.routing_status || 'admin_pending'} · {item.fallback_destination || 'designwish'}
          </Text>
          <Text style={styles.metaText}>
            AI 분석 연결: {item.ai_analysis_id ? `연결됨 (${item.ai_analysis_id})` : '일반 문의·견적 신청'}
          </Text>
          <TouchableOpacity
            style={styles.secondaryBtn}
            onPress={() => setExpandedEstimateId((current) => current === item.id ? null : item.id)}
          >
            <Text style={styles.secondaryText}>{expandedEstimateId === item.id ? '문의 내용 접기' : `문의 내용·첨부 보기 (${item.estimate_request_images?.length || 0})`}</Text>
          </TouchableOpacity>
          {assignedStore ? (
            <TouchableOpacity
              style={styles.secondaryBtn}
              onPress={() => assignEstimateRequest(item, null)}
            >
              <Text style={styles.secondaryText}>배정 해제</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            style={[styles.dangerBtn, deletingEstimateId === item.id && styles.disabledBtn]}
            disabled={deletingEstimateId === item.id}
            onPress={() => void deleteEstimateRequest(item)}
          >
            <Text style={styles.dangerText}>{deletingEstimateId === item.id ? '삭제 중...' : '문의·견적 신청 삭제'}</Text>
          </TouchableOpacity>

          <Text style={styles.itemText}>가게 배정</Text>
          {verifiedStores.length === 0 ? <Text style={styles.desc}>배정 가능한 인증 가게가 없습니다.</Text> : null}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
            {verifiedStores.map((store) => {
              const selected = assignedStoreId === store.id;

              return (
                <TouchableOpacity
                  key={store.id}
                  style={[styles.filterChip, selected && styles.filterChipActive]}
                  onPress={() => assignEstimateRequest(item, store.id)}
                >
                  <Text style={[styles.filterChipText, selected && styles.filterChipTextActive]}>
                    {store.display_name || '인증 가게'} · {getStoreCategoryLabel(store.store_category)}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
          {expandedEstimateId === item.id ? (
            <View>
              <Text style={styles.desc}>{item.description || '상세 내용 없음'}</Text>
              <InquiryAsAnalysis requestId={item.id} />
              <AttachmentGallery attachments={item.estimate_request_images || []} />
            </View>
          ) : null}
        </View>
      );
    })}
  </View>
) : null}

        {activeTab === 'security' ? (
  <View>
    <View style={styles.toolCard}>
      <Text style={styles.toolTitle}>최근 90일 접속기록 {authActivityLogs.length}건</Text>
      <Text style={styles.desc}>
        IP와 위치는 서버가 받은 요청 헤더 기준입니다. 위치 헤더가 없는 접속은 IP와 기기 정보만 표시됩니다.
      </Text>
    </View>

    {authActivityLogs.map((item) => {
      const user = users.find((userItem) => userItem.id === item.user_id);
      const userText = user?.display_name || user?.email || item.user_id;
      const deviceText = [
        item.platform,
        item.device_name,
        [item.os_name, item.os_version].filter(Boolean).join(' '),
        item.app_version ? `앱 ${item.app_version}` : null,
      ]
        .filter(Boolean)
        .join(' · ');

      return (
        <View key={item.id} style={styles.card}>
          <Text style={styles.cardTitle}>{getAuthActivityEventLabel(item.event_type)}</Text>
          <Text style={styles.desc}>{new Date(item.created_at).toLocaleString()}</Text>
          <Text style={styles.metaText}>계정: {userText}</Text>
          <Text style={styles.metaText}>사용자 ID: {item.user_id}</Text>
          <Text style={styles.metaText}>IP: {item.ip_address || 'IP 정보 없음'}</Text>
          <Text style={styles.metaText}>위치: {getAuthActivityLocationText(item)}</Text>
          <Text style={styles.metaText}>시간대: {item.timezone || '-'}</Text>
          <Text style={styles.metaText}>기기: {deviceText || '-'}</Text>
          {item.user_agent ? (
            <Text style={styles.metaText} numberOfLines={3}>
              User-Agent: {item.user_agent}
            </Text>
          ) : null}
        </View>
      );
    })}
  </View>
) : null}

        {activeTab === 'users' ? (
  <View>
    <View style={styles.toolCard}>
      <View style={styles.toolHeader}>
        <Text style={styles.toolTitle}>사용자 목록 {filteredUsers.length}명</Text>

        <TouchableOpacity style={styles.viewToggleBtn} onPress={() => toggleViewMode('users')}>
          <Text style={styles.viewToggleText}>
            {viewModes.users === 'grid' ? '한줄 보기' : '바둑판 보기'}
          </Text>
        </TouchableOpacity>
      </View>

      <TextInput
        style={styles.searchInput}
        placeholder="아이디, 이메일, 닉네임, 사업자번호, 상태 검색"
        value={userKeyword}
        onChangeText={setUserKeyword}
      />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {[
          ['all', '전체'],
          ['personal', '개인'],
          ['store', '가게'],
          ['verified_store', '인증가게'],
        ].map(([key, label]) => (
          <TouchableOpacity
            key={key}
            style={[styles.filterChip, userTypeFilter === key && styles.filterChipActive]}
            onPress={() => setUserTypeFilter(key)}
          >
            <Text style={[styles.filterChipText, userTypeFilter === key && styles.filterChipTextActive]}>
              {label}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
    </View>

    <View style={viewModes.users === 'grid' ? styles.gridWrap : styles.listWrap}>
      {filteredUsers.map((item) => (
        <View
          key={item.id}
          style={[
            styles.card,
            viewModes.users === 'grid' ? styles.gridCard : styles.listCard,
          ]}
        >
          <Text style={styles.cardTitle}>{item.display_name || item.email || '사용자'}</Text>
          <Text style={styles.desc}>
            {isVerifiedStoreUser(item) ? '인증가게' : item.user_type === 'store' ? '가게' : '개인'} · {item.role || 'user'} · 신고{' '}
            {item.reports_count ?? 0}
          </Text>
          <Text style={styles.metaText}>ID: {item.id}</Text>
          <Text style={styles.metaText}>상태: {item.status || 'active'}</Text>
          <Text style={styles.metaText}>표시 상태: {getUserStatusLabel(item)}</Text>
          <Text style={styles.metaText}>이메일: {item.email || '-'}</Text>
          <Text style={styles.metaText}>
            가게 인증: {item.business_verified ? '인증완료' : item.store_verification_status || 'none'}
          </Text>
          {isVerifiedStoreUser(item) ? (
            <Text style={styles.metaText}>
              가게 플랜: {getStorePlanLabel(item.store_subscription_plan)} ·{' '}
              {item.store_subscription_status || 'active'} · 지역광고{' '}
              {isLocalAdStoreUser(item) ? '사용중' : '미사용'}
            </Text>
          ) : null}
          {item.business_number ? (
            <Text style={styles.metaText}>사업자번호: {item.business_number}</Text>
          ) : null}

          {isUserRestricted(item) ? (
            <>
              <Text style={styles.metaText}>제한 만료: {getRestrictionUntilLabel(item)}</Text>
              <Text style={styles.metaText}>제한 사유: {item.restriction_reason || '-'}</Text>
            </>
          ) : null}

          {!isUserRestricted(item) && !isDeletionPendingUser(item) ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.restrictionRow}
            >
              {RESTRICTION_OPTIONS.map((option) => {
                const selected = (restrictionSelections[item.id] || '1') === option.value;

                return (
                  <TouchableOpacity
                    key={option.value}
                    style={[styles.filterChip, selected && styles.filterChipActive]}
                    onPress={() =>
                      setRestrictionSelections((prev) => ({
                        ...prev,
                        [item.id]: option.value,
                      }))
                    }
                  >
                    <Text
                      style={[
                        styles.filterChipText,
                        selected && styles.filterChipTextActive,
                      ]}
                    >
                      {option.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          ) : null}

          <TouchableOpacity
            style={[
              isUserRestricted(item) || isDeletionPendingUser(item)
                ? styles.secondaryBtn
                : styles.dangerBtn,
              isDeletionPendingUser(item) && styles.disabledBtn,
            ]}
            onPress={() => toggleUserSuspended(item)}
            disabled={isDeletionPendingUser(item)}
          >
            <Text
              style={
                isUserRestricted(item) || isDeletionPendingUser(item)
                  ? styles.secondaryText
                  : styles.dangerText
              }
            >
              {isDeletionPendingUser(item)
                ? '탈퇴 대기'
                : isUserRestricted(item)
                ? '이용제한 취소'
                : '이용 제한'}
            </Text>
          </TouchableOpacity>

          {isVerifiedStoreUser(item) ? (
            <>
              <View style={styles.storePlanButtonRow}>
                {(['free', 'basic', 'premium'] as const).map((plan) => {
                  const selected = item.store_subscription_plan === plan;

                  return (
                    <TouchableOpacity
                      key={plan}
                      style={[styles.storePlanButton, selected && styles.storePlanButtonActive]}
                      onPress={() => setStoreSubscriptionPlan(item, plan)}
                      disabled={selected}
                    >
                      <Text
                        style={[
                          styles.storePlanButtonText,
                          selected && styles.storePlanButtonTextActive,
                        ]}
                      >
                        {getStorePlanLabel(plan)}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <TouchableOpacity
                style={isLocalAdStoreUser(item) ? styles.secondaryBtn : styles.approveBtn}
                onPress={() => toggleStoreLocalAd(item)}
              >
                <Text style={isLocalAdStoreUser(item) ? styles.secondaryText : styles.approveText}>
                  {isLocalAdStoreUser(item) ? '지역광고 해제' : '지역광고 적용'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.dangerBtn}
                onPress={() => revokeStoreVerification(item)}
              >
                <Text style={styles.dangerText}>가게인증 취소</Text>
              </TouchableOpacity>
            </>
          ) : null}
        </View>
      ))}
    </View>
  </View>
) : null}

        {activeTab === 'listings' ? (
  <View>
    <View style={styles.toolCard}>
      <View style={styles.toolHeader}>
        <Text style={styles.toolTitle}>게시글 목록 {filteredListings.length}개</Text>

        <TouchableOpacity style={styles.viewToggleBtn} onPress={() => toggleViewMode('listings')}>
          <Text style={styles.viewToggleText}>
            {viewModes.listings === 'grid' ? '한줄 보기' : '바둑판 보기'}
          </Text>
        </TouchableOpacity>
      </View>

      <TextInput
        style={styles.searchInput}
        placeholder="게시글 ID, 제목, 작성자 ID 검색"
        value={listingKeyword}
        onChangeText={setListingKeyword}
      />

      <TouchableOpacity
        style={[styles.secondaryBtn, cleanupRunning && styles.disabledBtn]}
        onPress={cleanupExpiredListingDeletes}
        disabled={cleanupRunning}
      >
        <Text style={styles.secondaryText}>
          {cleanupRunning ? '정리 중...' : '삭제 취소 만료 게시글 정리'}
        </Text>
      </TouchableOpacity>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {(['all', 'today', '7days', '30days'] as DateFilter[]).map((item) => (
          <TouchableOpacity
            key={item}
            style={[styles.filterChip, listingDateFilter === item && styles.filterChipActive]}
            onPress={() => setListingDateFilter(item)}
          >
            <Text style={[styles.filterChipText, listingDateFilter === item && styles.filterChipTextActive]}>
              {getDateFilterLabel(item)}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {['all', ...listingStatuses].map((status) => (
          <TouchableOpacity
            key={status}
            style={[styles.filterChip, listingStatusFilter === status && styles.filterChipActive]}
            onPress={() => setListingStatusFilter(status)}
          >
            <Text style={[styles.filterChipText, listingStatusFilter === status && styles.filterChipTextActive]}>
              {status === 'all' ? '전체 상태' : status}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
    </View>

    <View style={viewModes.listings === 'grid' ? styles.gridWrap : styles.listWrap}>
      {filteredListings.map((item) => (
        <View
          key={item.id}
          style={[
            styles.card,
            viewModes.listings === 'grid' ? styles.gridCard : styles.listCard,
          ]}
        >
          <TouchableOpacity onPress={() => goToListingDetail(item.id)}>
            <Text style={styles.cardTitle}>{item.title}</Text>
            <Text style={styles.openDetailText}>게시글 보기</Text>
          </TouchableOpacity>

          <Text style={styles.desc}>
            #{item.id} · {item.price_text || '가격 문의'} · 상태 {item.status || 'active'}
          </Text>
          <Text style={styles.metaText}>작성자: {getListingAuthorText(item)}</Text>
          <Text style={styles.metaText}>작성자 ID: {item.author_id}</Text>
          <Text style={styles.metaText}>등록일: {new Date(item.created_at).toLocaleString()}</Text>

          {isListingDeletePending(item) ? (
            <>
              <Text style={styles.metaText}>
                삭제 요청: {formatAdminDate(item.admin_deleted_at) || '-'}
              </Text>
              <Text style={styles.metaText}>
                삭제 취소 가능 기한: {formatAdminDate(item.admin_delete_scheduled_at) || '-'}
              </Text>
            </>
          ) : null}

          <View style={styles.actionRow}>
            <TouchableOpacity
              style={[
                isListingHidden(item) ? styles.secondaryBtn : styles.dangerBtn,
                isListingDeletePending(item) && styles.disabledBtn,
              ]}
              onPress={() => toggleListingHidden(item)}
              disabled={isListingDeletePending(item)}
            >
              <Text style={isListingHidden(item) ? styles.secondaryText : styles.dangerText}>
                {isListingHidden(item) ? '숨김취소' : '숨김'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[
                isListingDeletePending(item) ? styles.secondaryBtn : styles.dangerBtn,
                isListingDeletePending(item) &&
                  !canCancelListingDelete(item) &&
                  styles.disabledBtn,
              ]}
              onPress={() =>
                isListingDeletePending(item)
                  ? cancelListingDelete(item)
                  : requestListingDelete(item)
              }
              disabled={isListingDeletePending(item) && !canCancelListingDelete(item)}
            >
              <Text
                style={
                  isListingDeletePending(item)
                    ? styles.secondaryText
                    : styles.dangerText
                }
              >
                {isListingDeletePending(item)
                  ? canCancelListingDelete(item)
                    ? '삭제 취소'
                    : '삭제 취소 만료'
                  : '삭제'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      ))}
    </View>
  </View>
) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#f9fafb',
  },
  container: {
    padding: 16,
    paddingBottom: 80,
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  title: {
    fontSize: 24,
    fontWeight: '900',
    color: '#111827',
  },
  desc: {
    marginTop: 4,
    fontSize: 13,
    color: '#6b7280',
  },
  loadingText: {
    color: '#6b7280',
    fontWeight: '700',
  },
  refreshBtn: {
    borderRadius: 12,
    backgroundColor: '#111827',
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  refreshText: {
    color: '#fff',
    fontWeight: '800',
  },
  tabRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 16,
  },
  tabBtn: {
    minWidth: '30%',
    flexGrow: 1,
    borderRadius: 12,
    backgroundColor: '#fff',
    paddingVertical: 10,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#e5e7eb',
  },
  tabBtnActive: {
    backgroundColor: '#2563eb',
    borderColor: '#2563eb',
  },
  tabText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#374151',
  },
  tabTextActive: {
    color: '#fff',
  },
  statsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  statCard: {
    width: '48%',
    borderRadius: 14,
    backgroundColor: '#fff',
    padding: 16,
    borderWidth: 1,
    borderColor: '#e5e7eb',
  },
  statValue: {
    fontSize: 26,
    fontWeight: '900',
    color: '#111827',
  },
  statLabel: {
    marginTop: 4,
    fontSize: 13,
    fontWeight: '800',
    color: '#6b7280',
  },
  card: {
    borderRadius: 14,
    backgroundColor: '#fff',
    padding: 16,
    borderWidth: 1,
    borderColor: '#e5e7eb',
    marginBottom: 12,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: '#111827',
  },
  itemText: {
    marginTop: 10,
    fontSize: 14,
    lineHeight: 20,
    color: '#374151',
  },
  metaText: {
    marginTop: 6,
    fontSize: 12,
    color: '#6b7280',
  },
  noteText: {
    marginTop: 8,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '700',
    color: '#b45309',
  },
  input: {
    marginTop: 12,
    borderWidth: 1,
    borderColor: '#d1d5db',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    backgroundColor: '#fff',
    fontSize: 14,
  },
  textarea: {
    minHeight: 120,
  },
  switchRow: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 12,
  },
  storePlanButtonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 12,
  },
  storePlanButton: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#d1d5db',
    backgroundColor: '#fff',
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  storePlanButtonActive: {
    borderColor: '#166534',
    backgroundColor: '#ecfdf5',
  },
  storePlanButtonText: {
    color: '#374151',
    fontSize: 12,
    fontWeight: '900',
  },
  storePlanButtonTextActive: {
    color: '#166534',
  },
  primaryBtn: {
    marginTop: 14,
    borderRadius: 12,
    backgroundColor: '#2563eb',
    paddingVertical: 12,
    alignItems: 'center',
  },
  primaryText: {
    color: '#fff',
    fontWeight: '900',
  },
  secondaryBtn: {
    marginTop: 12,
    borderRadius: 12,
    backgroundColor: '#f3f4f6',
    paddingHorizontal: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  secondaryText: {
    color: '#374151',
    fontWeight: '900',
  },
  approveBtn: {
    marginTop: 12,
    borderRadius: 12,
    backgroundColor: '#dcfce7',
    paddingHorizontal: 12,
    paddingVertical: 10,
    alignItems: 'center',
  },
  approveText: {
    color: '#15803d',
    fontWeight: '900',
  },
  toolCard: {
  borderRadius: 14,
  backgroundColor: '#fff',
  padding: 14,
  borderWidth: 1,
  borderColor: '#e5e7eb',
  marginBottom: 12,
},

toolHeader: {
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
},

toolTitle: {
  fontSize: 15,
  fontWeight: '900',
  color: '#111827',
},

viewToggleBtn: {
  borderRadius: 999,
  backgroundColor: '#111827',
  paddingHorizontal: 12,
  paddingVertical: 8,
},

viewToggleText: {
  color: '#fff',
  fontSize: 12,
  fontWeight: '900',
},

searchInput: {
  marginTop: 12,
  borderWidth: 1,
  borderColor: '#d1d5db',
  borderRadius: 12,
  paddingHorizontal: 12,
  paddingVertical: 10,
  backgroundColor: '#fff',
  fontSize: 14,
},

filterRow: {
  gap: 8,
  paddingTop: 10,
},

restrictionRow: {
  gap: 8,
  paddingTop: 12,
  paddingBottom: 2,
},

filterChip: {
  borderRadius: 999,
  borderWidth: 1,
  borderColor: '#e5e7eb',
  backgroundColor: '#fff',
  paddingHorizontal: 12,
  paddingVertical: 8,
},

filterChipActive: {
  backgroundColor: '#2563eb',
  borderColor: '#2563eb',
},

filterChipText: {
  fontSize: 12,
  fontWeight: '800',
  color: '#374151',
},

filterChipTextActive: {
  color: '#fff',
},

gridWrap: {
  flexDirection: 'row',
  flexWrap: 'wrap',
  gap: 10,
},

listWrap: {
  gap: 10,
},

gridCard: {
  width: '48%',
  marginBottom: 0,
},

listCard: {
  width: '100%',
  marginBottom: 0,
},

openDetailText: {
  marginTop: 4,
  fontSize: 12,
  fontWeight: '900',
  color: '#2563eb',
},
  dangerBtn: {
    marginTop: 12,
    borderRadius: 12,
    backgroundColor: '#fee2e2',
    paddingHorizontal: 12,
    paddingVertical: 10,
    alignItems: 'center',
  },
  dangerText: {
    color: '#dc2626',
    fontWeight: '900',
  },
  disabledBtn: {
    opacity: 0.55,
  },
});

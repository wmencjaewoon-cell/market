import { supabase } from './supabase';

// 기존 채팅의 약속잡기가 저장하는 메시지 형식이다. 희망일(desired_date)은 예약으로 취급하지 않는다.
const APPOINTMENT_PREFIX = '📅 약속 제안\n';
const APPOINTMENT_RESPONSE_PREFIX = '📅 약속 응답\n';
const PAGE_SIZE = 100;
const INACTIVE_STATUSES = new Set(['completed', 'canceled', 'cancelled', 'closed']);

export type AsHomeVisit = {
  id: string;
  kind: 'site_check' | 'project_schedule';
  roomId: string;
  requestId: number;
  title: string;
  projectName: string | null;
  scheduleStatus: string | null;
  storeName: string;
  storePhone: string | null;
  appointmentAt: number;
  endAt: number | null;
  hasTime: boolean;
};

type Relation<T> = T | T[] | null;
type VisitRoom = {
  id: string;
  title: string | null;
  listing_id: number | null;
  store_user_id: string | null;
  workflow_status: string | null;
  completed_at: string | null;
  estimate_requests: Relation<{
    id: number;
    user_id: string;
    title: string;
    status: string | null;
    preferred_store_user_id: string | null;
    assigned_store_user_id: string | null;
  }>;
  store_projects: Relation<{
    id: string;
    name: string;
    status: string | null;
    store_user_id: string | null;
    project_schedules: {
      id: string;
      title: string | null;
      start_date: string;
      end_date: string | null;
      start_time: string | null;
      end_time: string | null;
      status: string | null;
    }[] | null;
  }>;
  chat_room_members: { user_id: string }[];
};

type VisitMessage = {
  id: string;
  room_id: string;
  sender_id: string;
  message: string;
  created_at: string;
};

type VisitAppointmentResponse = {
  requestMessageId: string;
  status: 'accepted' | 'declined';
};

function first<T>(relation: Relation<T>): T | null {
  return Array.isArray(relation) ? relation[0] ?? null : relation;
}

export function parseVisitAppointment(message: string): number | null {
  if (!message.startsWith(APPOINTMENT_PREFIX)) return null;
  const match = message.slice(APPOINTMENT_PREFIX.length).trim().match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  // 채팅과 동일한 로컬 시각. Date의 2/30 -> 3/2 자동 보정은 허용하지 않는다.
  const date = new Date(year, month - 1, day, hour, minute);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day
    || date.getHours() !== hour || date.getMinutes() !== minute) return null;
  return date.getTime();
}

export function parseVisitAppointmentResponse(message: string): VisitAppointmentResponse | null {
  if (!message.startsWith(APPOINTMENT_RESPONSE_PREFIX)) return null;
  const requestIdMatch = message.match(/^📅 약속 응답\n제안 ID:\s*([^\n]+)$/m);
  const statusMatch = message.match(/상태:\s*(accepted|declined)/);
  if (!requestIdMatch || !statusMatch) return null;
  return {
    requestMessageId: requestIdMatch[1].trim(),
    status: statusMatch[1] as VisitAppointmentResponse['status'],
  };
}

function parseScheduleDate(dateValue: string | null | undefined, timeValue?: string | null): number | null {
  const dateMatch = String(dateValue || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!dateMatch) return null;
  const timeMatch = timeValue ? String(timeValue).trim().match(/^(\d{2}):(\d{2})(?::\d{2})?$/) : null;
  if (timeValue && !timeMatch) return null;
  const [year, month, day] = dateMatch.slice(1).map(Number);
  const hour = timeMatch ? Number(timeMatch[1]) : 0;
  const minute = timeMatch ? Number(timeMatch[2]) : 0;
  const date = new Date(year, month - 1, day, hour, minute);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day
    || date.getHours() !== hour || date.getMinutes() !== minute) return null;
  return date.getTime();
}

/** 고객·가게 구분 없이 현재 본인이 참여 중인 문의 방만 읽는다. RLS도 함께 적용된다. */
export async function fetchAsHomeVisits(userId: string, now = new Date()): Promise<AsHomeVisit[]> {
  if (!userId) return [];
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const visits: (AsHomeVisit & { storeId: string })[] = [];
  const addedScheduleIds = new Set<string>();

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await supabase.from('chat_rooms').select(`
      id, title, listing_id, store_user_id, workflow_status, completed_at,
      estimate_requests!inner (
        id, user_id, title, status, preferred_store_user_id, assigned_store_user_id
      ),
      store_projects (
        id, name, status, store_user_id,
        project_schedules (id, title, start_date, end_date, start_time, end_time, status)
      ),
      chat_room_members!inner (user_id)
    `)
      .eq('chat_room_members.user_id', userId)
      .is('listing_id', null)
      .order('id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;

    const rooms = (data ?? []) as unknown as VisitRoom[];
    const roomIds = rooms.map(room => room.id);
    const requestByRoomId = new Map<string, VisitMessage>();
    const responseByRequestId = new Map<string, { sender_id: string; status: 'accepted' | 'declined' }>();
    if (roomIds.length > 0) {
      const [requestResult, responseResult] = await Promise.all([
        supabase.from('chat_messages')
          .select('id, room_id, sender_id, message, created_at')
          .in('room_id', roomIds)
          .like('message', `${APPOINTMENT_PREFIX}%`)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false }),
        supabase.from('chat_messages')
          .select('id, room_id, sender_id, message, created_at')
          .in('room_id', roomIds)
          .like('message', `${APPOINTMENT_RESPONSE_PREFIX}%`)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false }),
      ]);
      if (requestResult.error) throw requestResult.error;
      if (responseResult.error) throw responseResult.error;
      for (const requestRow of (requestResult.data ?? []) as VisitMessage[]) {
        if (!requestByRoomId.has(requestRow.room_id)) requestByRoomId.set(requestRow.room_id, requestRow);
      }
      for (const responseRow of (responseResult.data ?? []) as VisitMessage[]) {
        const parsed = parseVisitAppointmentResponse(responseRow.message);
        if (parsed && !responseByRequestId.has(parsed.requestMessageId)) {
          responseByRequestId.set(parsed.requestMessageId, {
            sender_id: responseRow.sender_id,
            status: parsed.status,
          });
        }
      }
    }

    for (const room of rooms) {
      const request = first(room.estimate_requests);
      const project = first(room.store_projects);
      const storeId = room.store_user_id || project?.store_user_id
        || request?.assigned_store_user_id || request?.preferred_store_user_id || null;
      if (!request || room.listing_id != null || !storeId
        || !room.chat_room_members.some(member => member.user_id === userId)
        || room.completed_at || [room.workflow_status, request.status, project?.status]
          .some(status => status && INACTIVE_STATUSES.has(status))) continue;

      for (const schedule of project?.project_schedules ?? []) {
        const scheduleId = String(schedule.id || '');
        if (!scheduleId || addedScheduleIds.has(scheduleId)
          || schedule.status === 'canceled' || schedule.status === 'cancelled' || schedule.status === 'done') continue;
        const hasTime = !!schedule.start_time;
        const appointmentAt = parseScheduleDate(schedule.start_date, schedule.start_time);
        const endDate = schedule.end_date || schedule.start_date;
        const endAt = parseScheduleDate(endDate, schedule.end_time || schedule.start_time);
        const endDay = parseScheduleDate(endDate);
        if (appointmentAt === null || endDay === null || endDay < today.getTime()) continue;
        addedScheduleIds.add(scheduleId);
        visits.push({
          id: `project-schedule-${scheduleId}`,
          kind: 'project_schedule',
          roomId: room.id,
          requestId: request.id,
          title: schedule.title?.trim() || project?.name || room.title || request.title || '현장 일정',
          projectName: project?.name || room.title || request.title || null,
          scheduleStatus: schedule.status,
          appointmentAt,
          endAt: endAt === appointmentAt ? null : endAt,
          hasTime,
          storeId,
          storeName: '담당 가게',
          storePhone: null,
        });
      }

      // 먼저 최신 약속 한 건을 선택한 뒤 날짜를 검사해야 변경 전의 약속이 다시 나타나지 않는다.
      const requestMessage = requestByRoomId.get(room.id);
      const appointmentAt = parseVisitAppointment(requestMessage?.message ?? '');
      const response = requestMessage ? responseByRequestId.get(String(requestMessage.id)) : null;
      // 제안자 본인이 보낸 응답은 확정으로 취급하지 않는다.
      if (!response || response.status !== 'accepted' || response.sender_id === requestMessage?.sender_id) continue;
      if (appointmentAt === null || appointmentAt < today.getTime()) continue;
      visits.push({
        id: `site-check-${requestMessage?.id || room.id}`,
        kind: 'site_check',
        roomId: room.id, requestId: request.id,
        title: room.title || project?.name || request.title,
        projectName: project?.name || null,
        scheduleStatus: null,
        appointmentAt, storeId,
        endAt: null,
        hasTime: true,
        storeName: '담당 가게', storePhone: null,
      });
    }
    if (rooms.length < PAGE_SIZE) break;
  }

  const storeIds = [...new Set(visits.map(visit => visit.storeId))];
  const stores = new Map<string, { display_name: string | null; phone: string | null }>();
  for (let offset = 0; offset < storeIds.length; offset += PAGE_SIZE) {
    const { data, error } = await supabase.from('profiles').select('id, display_name, phone')
      .in('id', storeIds.slice(offset, offset + PAGE_SIZE)).eq('user_type', 'store');
    if (error) throw error;
    for (const store of data ?? []) stores.set(store.id, store);
  }

  return visits.sort((a, b) => a.appointmentAt - b.appointmentAt || a.id.localeCompare(b.id))
    .map(({ storeId, ...visit }) => {
      const store = stores.get(storeId);
      const phone = (store?.phone ?? '').replace(/[\s()-]/g, '');
      return {
        ...visit, storeName: store?.display_name || visit.storeName,
        storePhone: /^\+?\d{8,15}$/.test(phone) ? phone : null,
      };
    });
}

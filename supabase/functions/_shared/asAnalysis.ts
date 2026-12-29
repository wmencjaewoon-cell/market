// Shared, dependency-free contract: the app renders only the server's policy-filtered result.
export const AS_ANALYSIS_VERSION = 3;
export const AS_CONSENT_VERSION = '2026-09-28';
export const AS_MEDIA_BUCKET = 'as-analysis-media';
export const AS_MAX_IMAGES = 5;

export const AS_MAX_VIDEOS = 1;

export const AS_MAX_ATTACHMENTS =
  AS_MAX_IMAGES + AS_MAX_VIDEOS;

export const AS_MAX_VIDEO_SECONDS = 60;
export const AS_HAZARDS = {
  electrical: '전기', gas: '가스', electrical_leak: '누전', hidden_pipe: '벽 내부 배관',
  structural: '구조 균열', major_leak: '천장 누수·대형 누수', heating: '보일러·난방 핵심부',
} as const;
export type AsHazard = keyof typeof AS_HAZARDS;
export const AS_GUIDE_KEYS = ['furniture_felt_pad', 'cabinet_knob'] as const;
export type AsGuideKey = typeof AS_GUIDE_KEYS[number];
export type AsRecommendation = 'self_repair' | 'complex' | 'expert_required' | 'needs_more_info' | 'emergency';
export const AS_RESULT_LABELS: Record<AsRecommendation, string> = {
  self_repair: '셀프 수리가 가능한 저위험 작업으로 보여요',
  complex: '직접 수리하기에는 복잡한 작업으로 보여요',
  expert_required: '전문가 점검이 필요해요',
  needs_more_info: '추가 확인이 필요해요',
  emergency: '긴급한 위험이 의심돼요',
};
export type AsMediaSpec = { mime_type: string; bytes: number; duration_seconds: number | null };
export type AsAnalysisInput = {
  home_id?: string | null;
  description: string;
  categories: string[];
  symptoms: string[];

  safety_answer:
    | 'none'
    | 'unsure'
    | 'hazard';

  hazards: AsHazard[];

  consent_version: string;

  media: AsMediaSpec[];

  // Only the server appends previous answers after validating the active card.
  clarification_history?: AsClarificationAnswer[];
  clarification_answer?:
    AsClarificationAnswer | null;
};


export type AsGuide = {
  key: AsGuideKey; title: string; applicability: string; tools: string[]; steps: string[];
  warnings: string[]; stop_conditions: string[]; status: 'draft' | 'published';
  reviewed_at: string | null; reviewed_by: string | null;
};

export type AsProcedureSource =
  | 'ai'
  | 'guide'
  | 'none';

export type AsClarificationOption = {
  value: string;
  label: string;
};

export type AsClarification = {
  question: string;
  options: AsClarificationOption[];
};

export type AsClarificationAnswer = {
  question: string;
  value: string;
  label: string;
};


export type AsPurchaseSearch = {
  item: string;
  store_types: string[];
};

export type AsModelResult = {
  issue_area: string;

  problem_summary: string;

  observations: string[];

  possible_causes: string[];

  hazards: AsHazard[];

  safety_uncertain: boolean;

  risk_level:
    | 'low'
    | 'medium'
    | 'high'
    | 'unknown';

  recommended_action:
    AsRecommendation;

  repairability:
    | 'repair_possible'
    | 'replacement_possible'
    | 'unknown';

  reason: string;

  follow_up_questions: string[];

  clarification?: AsClarification | null;

  limitations: string[];

  /*
  * complex / expert_required 결과에서
  * 직접 수리 절차 대신 제공하는 안내입니다.
  */
  safe_checks: string[];

  professional_checks: string[];

  likely_parts: string[];

  professional_tools: string[];
  repair_overview: string[];

  /*
   * 저위험 셀프수리일 때만 사용한다.
   * 위험하거나 불확실한 경우 빈 배열이어야 한다.
   */
  tools: string[];

  parts: string[];

  repair_steps: string[];

  stop_conditions: string[];

  // AI가 판단한 판매점 유형 및 수리 업체 검색어입니다.
  purchase_search: AsPurchaseSearch[];
  service_search: string[];

  guide_key: AsGuideKey | null;
};


export type AsDifficulty = 'easy' | 'moderate' | 'hard' | 'unknown';
export type AsReportStatus = 'complete' | 'manual_unavailable' | 'insufficient' | 'safety_review';

export type AsAnalysisResult =
  Omit<AsModelResult, 'guide_key'> & {
    schema_version: number;
    core_action?: AsRecommendation;
    core_risk_level?: AsModelResult['risk_level'];
    difficulty?: AsDifficulty;
    materials?: string[];
    report_status?: AsReportStatus;

    source:
      | 'ai'
      | 'safety_policy';

    diy_possible:
      boolean | null;

    expert_required:
      boolean | null;

    guide:
      AsGuide | null;

    safety_warning:
      string;

    guide_pending_review:
      boolean;

    procedure_source:
      AsProcedureSource;
  };


export type AsAnalysisRecord = {
  id: string; status: 'uploading' | 'processing' | 'completed' | 'failed';
  result: AsAnalysisResult | null; error_message: string | null; created_at: string;
  input_payload?: AsAnalysisInput;
  answers?: AsClarificationAnswer[];
  linked_request_id?: number | null;
};
export const AS_MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/heic': 'heic', 'image/heif': 'heif',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-m4v': 'm4v',
};

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('잘못된 분석 데이터입니다.');
  return value as Record<string, unknown>;
}
function text(value: unknown, limit = 600): string {
  if (typeof value !== 'string' || value.length > limit) throw new Error('분석 문장의 형식이나 길이가 올바르지 않습니다.');
  return value.trim();
}
function texts(value: unknown, count = 8, limit = 600): string[] {
  if (!Array.isArray(value) || value.length > count) throw new Error('분석 목록 형식이 올바르지 않습니다.');
  return value.map(item => text(item, limit)).filter(Boolean);
}
function choice<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) throw new Error('알 수 없는 분석 분류입니다.');
  return value as T;
}
// 검색 힌트는 부가 정보이므로, 누락되거나 잘못된 항목은
// 분석 전체를 실패시키지 않고 제외합니다. report.py와 동일한 제한입니다.
function parseSearchTerms(value: unknown): string[] {
  if (!Array.isArray(value)) return [];

  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const term = entry.trim();
    if (
      !/^[가-힣A-Za-z0-9][가-힣A-Za-z0-9 ·&()\-]{0,39}$/.test(term)
      || !/[가-힣A-Za-z]/.test(term)
    ) continue;

    const cleaned = term.replace(/ +/g, ' ');
    const key = itemKey(cleaned);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= 4) break;
  }
  return result;
}

function itemKey(value: string) {
  return value.replace(/\s/g, '').toLowerCase();
}

function parsePurchaseSearch(value: unknown): AsPurchaseSearch[] {
  if (!Array.isArray(value)) return [];

  const result: AsPurchaseSearch[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const data = entry as Record<string, unknown>;
    if (typeof data.item !== 'string') continue;
    const item = data.item.trim();
    if (!item || item.length > 160) continue;
    const storeTypes = parseSearchTerms(data.store_types);
    const key = itemKey(item);
    if (!storeTypes.length) continue;
    const existing = result.find(entry => itemKey(entry.item) === key);
    if (existing) existing.store_types = parseSearchTerms([...existing.store_types, ...storeTypes]);
    else if (result.length < 6) result.push({ item, store_types: storeTypes });
  }
  return result;
}

function isSearchableAction(action: AsRecommendation): boolean {
  return action === 'self_repair'
    || action === 'complex'
    || action === 'expert_required';
}

// 최종 결과에 실제 남은 물품만 검색에 사용합니다.
// 물품별 판매점 매핑은 하드코딩하지 않습니다.
function filterPurchaseSearch(
  entries: AsPurchaseSearch[],
  allowedItems: string[],
): AsPurchaseSearch[] {
  const allowed = new Map(
    allowedItems.map(item => [itemKey(item), item]),
  );
  return entries.flatMap(entry => {
    const item = allowed.get(itemKey(entry.item));
    return item === undefined ? [] : [{ ...entry, item }];
  });
}

function questionKey(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');
}

function sameQuestion(left: string, right: string) {
  const stem = (question: string) => questionKey(question)
    .replace(/^(?:혹시|이미확인한범위에서|현재)/, '')
    .replace(/(?:인가요|입니까|일까요|이세요|나요|습니까|는지요|세요|요)$/, '');
  const a = stem(left);
  const b = stem(right);
  return a === b || (Math.min(a.length, b.length) >= 8 && (a.endsWith(b) || b.endsWith(a)));
}

export function clarificationAnswers(input?: AsAnalysisInput): AsClarificationAnswer[] {
  return [...(input?.clarification_history ?? []), ...(input?.clarification_answer ? [input.clarification_answer] : [])];
}

// Market accepts two previous turns plus the active answer. A question must
// never enter the symptom text that Core scans for observed hazards.
const CORE_PRIOR_TURNS = 2;
export function coreConversation(input: AsAnalysisInput) {
  const history = input.clarification_history ?? [];
  // A draft started on a previous release can already exceed the new limit.
  const older = history.slice(0, -CORE_PRIOR_TURNS).map(({ question, label }) =>
    detectAsHazards(question).length || hasEmergencySigns(question)
      ? '이전 안전 확인 답변: ' + label
      : '이전 질문: ' + question + '\n답변: ' + label);
  return {
    description: [input.description, ...older].filter(Boolean).join('\n'),
    clarification_history: history.slice(-CORE_PRIOR_TURNS),
    clarification_answer: input.clarification_answer ?? null,
  };
}

function parseClarification(value: unknown): AsClarification | null {
  if (value == null) return null;
  const data = object(value);
  const question = text(data.question, 200);
  if (!questionKey(question) || !Array.isArray(data.options) || data.options.length > 4) {
    throw new Error('추가 확인 질문이 올바르지 않습니다.');
  }
  const options: AsClarificationOption[] = [];
  for (const raw of data.options) {
    const option = object(raw);
    const value = text(option.value, 80);
    const label = text(option.label, 120);
    if (!/^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(value) || !questionKey(label)) continue;
    if (options.some(item => item.value === value || questionKey(item.label) === questionKey(label))) continue;
    options.push({ value, label });
  }
  return options.length >= 2 ? { question, options } : null;
}

function parseClarificationAnswer(
  value: unknown,
): AsClarificationAnswer | null {
  if (
    value === null
    || value === undefined
  ) {
    return null;
  }

  const data =
    object(value);

  const question =
    text(
      data.question,
      200,
    );

  const optionValue =
    text(
      data.value,
      80,
    );

  const label =
    text(
      data.label,
      120,
    );

  if (
    !question
    || !optionValue
    || !label
  ) {
    throw new Error(
      '추가 확인 답변 형식이 올바르지 않습니다.',
    );
  }

  if (
    !/^[a-z0-9]+(?:_[a-z0-9]+)*$/
      .test(optionValue)
  ) {
    throw new Error(
      '추가 확인 선택값이 올바르지 않습니다.',
    );
  }

  return {
    question,
    value:
      optionValue,
    label,
  };
}

const hazardKeys = Object.keys(AS_HAZARDS) as AsHazard[];
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseAnalysisInput(value: unknown): AsAnalysisInput {
  const input = object(value);
  const media = input.media;
  if (!Array.isArray(media) || media.length > AS_MAX_ATTACHMENTS) {
  throw new Error(
    '사진은 최대 5장, 영상은 최대 1개까지 첨부할 수 있습니다.'
  );
}
  const specs = media.map((item): AsMediaSpec => {
    const spec = object(item);
    const mime = text(spec.mime_type, 80);
    if (!AS_MIME_EXTENSIONS[mime]) throw new Error('분석에는 JPG, PNG, WebP, HEIC 사진 또는 MP4, MOV, M4V, WebM 영상을 사용해 주세요.');
    const video = mime.startsWith('video/');
    if (!Number.isSafeInteger(spec.bytes) || Number(spec.bytes) <= 0 || Number(spec.bytes) > (video ? 30 : 10) * 1024 * 1024) {
      throw new Error('사진은 10MB, 영상은 30MB 이하로 첨부해 주세요.');
    }
    const duration = spec.duration_seconds;
    if (
  video &&
  duration !== null &&
  (
    typeof duration !== 'number' ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    duration > AS_MAX_VIDEO_SECONDS
  )
) {
  throw new Error(
    `분석할 영상은 ${AS_MAX_VIDEO_SECONDS}초 이하로 선택해 주세요.`
  );
}
    return { mime_type: mime, bytes: Number(spec.bytes), duration_seconds: video && typeof duration === 'number' ? duration : null };
  });
const imageCount =
  specs.filter(
    spec =>
      spec.mime_type.startsWith('image/')
  ).length;

const videoCount =
  specs.filter(
    spec =>
      spec.mime_type.startsWith('video/')
  ).length;

if (imageCount > AS_MAX_IMAGES) {
  throw new Error(
    `사진은 최대 ${AS_MAX_IMAGES}장까지 가능합니다.`
  );
}

if (videoCount > AS_MAX_VIDEOS) {
  throw new Error(
    `영상은 최대 ${AS_MAX_VIDEOS}개까지 가능합니다.`
  );
}
  const history = input.clarification_history ?? [];
  if (!Array.isArray(history) || history.length > 4) throw new Error('추가 확인 내역이 올바르지 않습니다.');
  const hazards = texts(input.hazards, 7, 40).map(item => choice(item, hazardKeys));
  const safety = choice(input.safety_answer, ['none', 'unsure', 'hazard']);
  if (safety === 'hazard' && !hazards.length) throw new Error('해당하는 위험 분야를 선택해 주세요.');
  if (safety !== 'hazard' && hazards.length) throw new Error('위험 확인 응답을 다시 선택해 주세요.');
  if (input.consent_version !== AS_CONSENT_VERSION) throw new Error('증상과 첨부파일(선택)의 AI 전송에 동의해 주세요.');
  const description = text(input.description, 2000);
  const symptoms = texts(input.symptoms, 10, 100);
  if (!description && !symptoms.length) throw new Error('증상을 선택하거나 간단히 입력해 주세요.');
  return {
  ...(input.home_id === null || input.home_id === undefined
    ? {}
    : typeof input.home_id === 'string' && uuidPattern.test(input.home_id)
      ? { home_id: input.home_id }
      : (() => { throw new Error('선택한 집 정보가 올바르지 않습니다.'); })()),

  description,

  symptoms,

  categories:
    texts(
      input.categories,
      15,
      80,
    ),

  safety_answer:
    safety,

  hazards:
    [...new Set(hazards)],

  consent_version:
    AS_CONSENT_VERSION,

  media:
    specs,

  ...(history.length ? { clarification_history: history.map(item => {
    const answer = parseClarificationAnswer(item);
    if (!answer) throw new Error('추가 확인 내역이 올바르지 않습니다.');
    return answer;
  }) } : {}),
  clarification_answer:
    parseClarificationAnswer(
      input.clarification_answer,
    ),
};
}

// Match actual signs, not a negated observation or part of an unrelated word.
// Process clauses separately so a denial cannot erase a second, positive sign.
const sign = /(?:가스\s*냄새|(?:탄|타는)\s*냄새|연기|스파크|불꽃|과열|감전|누전|누수|침수|물기|균열)/.source;
const deniedSigns = new RegExp(
  `${sign}(?:\\s*(?:나|와|과|,|·)\\s*${sign})*\\s*(?:은|는|가|이|도)?\\s*(?:전혀\\s*)?(?:없(?!지|는\\s*건\\s*아)|아니(?!지)|나지\\s*않|보이지\\s*않|발생하지\\s*않)`, 'g',
);
function observed(value: string) {
  return value.normalize('NFKC').replace(deniedSigns, '\n').replace(/조금/g, ' ').replace(/가스(?:켓|킷)/g, ' ').replace(/[.!?。]/g, '\n');
}

const structuralDamage = /(?:내력벽|외벽|벽체|벽(?=에|\s)|천장|구조체|구조물|기둥|슬래브|(?:^|\s)보(?=에|가|의|\s|$)).{0,12}(?:균열|갈라|금(?=이|을|갔|가|\s|$)|손상|파손)|구조\s*(?:균열|손상|문제)|붕괴|structural|collapse/i;

export function detectAsHazards(value: string): AsHazard[] {
  const evidence = observed(value);
  const rules: [AsHazard, RegExp][] = [
    ['electrical', /분전반|배전반|배선|전선|감전|스파크|합선|차단기.{0,8}(내부|탄|연기|불꽃)|콘센트.{0,10}(내부|탄|연기|불꽃|과열|고장|젖|물(?:기|이|을|방울|\s|$)|누수)|electrical panel|wiring|sparks?/i],
    ['gas', /가스|일산화탄소|\bgas\b|carbon monoxide/i],
    ['electrical_leak', /누전|합선|short circuit/i],
    ['hidden_pipe', /(?:벽\s*(?:속|안쪽|내부)|매립|바닥\s*속).{0,12}(배관|누수|수도|물이)|벽(?:면|에서|에선|에|\s).{0,8}(?:배관|누수|물(?:이|방울)?\s*(?:새|흐|나오|떨어))|내부\s*배관|concealed pipe/i],
    ['structural', structuralDamage],
    ['major_leak', /천장.{0,15}(물(?:이|방울|기|\s|$)|누수|젖|처짐)|대(?:형|량)\s*누수|물.{0,5}쏟아|침수|ceiling.{0,15}leak|flood/i],
    ['heating', /보일러|난방|연소기|boiler|heating/i],
  ];
  return rules.filter(([, pattern]) => pattern.test(evidence)).map(([key]) => key);
}

export function hasEmergencySigns(value: string): boolean {
  return /가스.{0,12}(냄새|새(?:는|고|요|어|서|면|져|\s|$)|샌|샙|누출)|대량\s*누수|침수|연기|불꽃|(?:탄|타는)\s*냄새|감전|붕괴|천장.{0,12}(처지|무너)|gas.{0,10}(smell|leak)|smoke|sparks/i.test(observed(value));
}

export function parseModelResult(
  value: unknown,
): AsModelResult {
  const data =
    object(value);


  if (
    typeof data.safety_uncertain
      !== 'boolean'
  ) {
    throw new Error(
      '위험 확인 결과가 없습니다.',
    );
  }


  const result:
    AsModelResult = {
      issue_area:
        text(
          data.issue_area,
          150,
        ),

      problem_summary:
        text(
          data.problem_summary,
        ),

      observations:
        texts(
          data.observations,
        ),

      possible_causes:
        texts(
          data.possible_causes,
        ),

      hazards:
        texts(
          data.hazards,
          7,
          40,
        ).map(
          value =>
            choice(
              value,
              hazardKeys,
            )
        ),

      safety_uncertain:
        data.safety_uncertain,

      risk_level:
        choice(
          data.risk_level,
          [
            'low',
            'medium',
            'high',
            'unknown',
          ],
        ),

      recommended_action:
        choice(
          data.recommended_action,
          [
            'self_repair',
            'complex',
            'expert_required',
            'needs_more_info',
            'emergency',
          ],
        ),

      repairability:
        choice(
          data.repairability,
          [
            'repair_possible',
            'replacement_possible',
            'unknown',
          ],
        ),

      reason:
        text(
          data.reason,
        ),

      follow_up_questions:
        texts(
          data.follow_up_questions,
          5,
        ),

      clarification:
        parseClarification(
          data.clarification,
        ),

      limitations:
        texts(
          data.limitations,
        ),

      safe_checks:
        texts(
          data.safe_checks,
          6,
          300,
        ),

      professional_checks:
        texts(
          data.professional_checks,
          8,
          300,
        ),

      likely_parts:
        texts(
          data.likely_parts,
          8,
          160,
        ),

      professional_tools:
        Array.isArray(
          data.professional_tools,
        )
          ? texts(
              data.professional_tools,
              8,
              160,
            )
          : [],

      repair_overview:
        Array.isArray(
          data.repair_overview,
        )
          ? texts(
              data.repair_overview,
              5,
              600,
            )
          : [],

      tools:
        texts(
          data.tools,
          10,
          120,
        ),

      parts:
        texts(
          data.parts,
          10,
          160,
        ),

      repair_steps:
        texts(
          data.repair_steps,
          10,
          600,
        ),

      stop_conditions:
        texts(
          data.stop_conditions,
          8,
          600,
        ),

      purchase_search:
        parsePurchaseSearch(data.purchase_search),

      service_search:
        parseSearchTerms(data.service_search),

      guide_key:
        data.guide_key === null
          ? null
          : choice(
              data.guide_key,
              AS_GUIDE_KEYS,
            ),
    };


  if (
    !result.issue_area
    || !result.problem_summary
    || !result.reason
  ) {
    throw new Error(
      '분석 결과가 불완전합니다.',
    );
  }


  return result;
}

export function safetyOnlyResult(
  hazards: AsHazard[],
  emergency: boolean,
): AsAnalysisResult {
  return {
    schema_version:
      AS_ANALYSIS_VERSION,

    source:
      'safety_policy',

    issue_area:
      hazards
        .map(
          key =>
            AS_HAZARDS[key]
        )
        .join(' · ')
      || '위험 징후 확인 필요',

    problem_summary:
      '위험 가능성이 있는 증상으로, 작성한 내용과 첨부자료만으로 안전 여부를 판단할 수 없습니다.',

    observations: [],

    possible_causes: [],

    hazards,

    safety_uncertain:
      true,

    risk_level:
      'high',

    recommended_action:
      emergency
        ? 'emergency'
        : 'expert_required',

    repairability:
      'unknown',

    reason:
      emergency
        ? '긴급 위험 가능성이 있어 일반 상담보다 안전 확보가 우선입니다.'
        : '직접 작업하지 말고 해당 분야 전문가의 점검을 받아 주세요.',

    follow_up_questions: [],

    clarification:
      null,

    limitations: [
      '이 안내는 위험 분류이며 고장 원인을 확정한 진단이 아닙니다.',
    ],

    safe_checks: [],

    professional_checks: [],

    likely_parts: [],

    professional_tools: [],

    repair_overview: [],

    tools: [],

    parts: [],

    repair_steps: [],

    stop_conditions: [],

    purchase_search: [],
    service_search: [],

    diy_possible:
      false,

    expert_required:
      true,

    guide:
      null,

    guide_pending_review:
      false,

    procedure_source:
      'none',

    safety_warning:
      emergency
        ? '접근하지 말고 안전한 곳으로 이동하세요. 긴급 위험이 있으면 119에 연락하세요.'
        : '직접 작업하지 말고 관련 전문가에게 문의하세요.',
  };
}

export function inputSafetyResult(
  input: AsAnalysisInput,
): AsAnalysisResult | null {

  // A combined trade category alone cannot establish which of its trades is affected.
  const value = [
    ...input.categories.filter(category => !category.includes('/')),
    ...input.symptoms,
    input.description,
    ...clarificationAnswers(input).map(answer => answer.label),
  ]
    .filter(Boolean)
    .join('\n');

  const hazards = [
    ...new Set([
      ...input.hazards,
      ...detectAsHazards(
        value,
      ),
    ]),
  ];

  const emergency =
    hasEmergencySigns(
      value,
    );

  return hazards.length || emergency
    ? safetyOnlyResult(
        hazards,
        emergency,
      )
    : null;
}

function hasForbiddenProcedureText(value: string): boolean {
  // Do not match 보 in 보호/보이는 or 금 in 조금/금속.
  const content = observed(value);
  return structuralDamage.test(content) ||
    /가스|LPG|분전반|배전반|(?:차단기|콘센트).{0,8}내부|전선|배선|누전|감전|220V|보일러.{0,10}(내부|연소)|벽\s*(?:속|내부)|매립.{0,10}배관|구조체|천장.{0,10}(누수|처짐)|화재|연기|불꽃|탄\s*냄새|대량\s*누수|침수/i.test(content);
}

function hasForbiddenSafeCheck(value: string) {
  return hasForbiddenProcedureText(value) || /분해|해체|뜯어/.test(value);
}

// Some Market versions send only a referral and the failure reason. Web
// presentation fields, when supplied, are authoritative. No category rules.
export function reportStatus(result: AsAnalysisResult | AsModelResult): AsReportStatus {
  if ('report_status' in result && result.report_status) return result.report_status;
  if (result.recommended_action === 'expert_required' && result.risk_level !== 'high'
    && !result.hazards.length && !result.safety_uncertain
    && /(?:안내|절차|매뉴얼|진단).{0,12}(?:검증|생성)(?:하지 못|에 실패| 실패)/.test(result.reason)) return 'manual_unavailable';
  if (result.recommended_action === 'expert_required' && result.risk_level !== 'high' && !result.hazards.length
    && /(?:알려주신 내용으로는|현재 설명으로는) 작업 범위를 정하기 어렵/.test(result.reason)) return 'insufficient';
  return 'complete';
}

export function reportLabel(result: AsAnalysisResult) {
  switch (reportStatus(result)) {
    case 'manual_unavailable': return '상세 수리 안내를 검증하지 못했어요';
    case 'insufficient': return '진단 정보를 더 확인해야 해요';
    default: return AS_RESULT_LABELS[result.recommended_action];
  }
}

export function applyAsSafetyPolicy(input: AsAnalysisInput, raw: unknown, guides: AsGuide[]): AsAnalysisResult {
  const preliminary = inputSafetyResult(input);
  if (preliminary) return preliminary;
  const data = object(raw);
  const model = parseModelResult(raw);
  const presentation = object(data.presentation ?? data.diagnostics ?? data);
  const difficulty = ['easy', 'moderate', 'hard', 'unknown'].includes(String(presentation.difficulty))
    ? presentation.difficulty as AsDifficulty : undefined;
  const origin = { core_action: model.recommended_action, core_risk_level: model.risk_level, ...(difficulty ? { difficulty } : {}) };
  const evidence = model.observations.map(item => `${model.issue_area} ${item}`).join('\n');
  const hazards = [...new Set([...model.hazards, ...detectAsHazards(evidence)])];
  const emergency = model.recommended_action === 'emergency' || hasEmergencySigns(evidence);
  const pending = model.clarification;
  const questions = [...model.follow_up_questions, ...(pending
    ? [pending.question, ...pending.options.map(option => option.label)] : [])].join('\n');
  const unsafeNarrative = /https?:\/\/|분해해\s*[보볼]|분해하[여고]\s*[보볼]|(?:풀어|뜯어)\s*[보볼]|unscrew\b/i;
  const professional = model.recommended_action === 'expert_required' || model.recommended_action === 'complex';

  if (hazards.length || model.risk_level === 'high' || emergency) {
    const safe = safetyOnlyResult(hazards, emergency);
    // Preserve Core's safety notices. Never expose DIY steps or purchase advice here.
    const keep = (emergency ? model.recommended_action === 'emergency' : professional)
      && !unsafeNarrative.test([model.problem_summary, model.reason].join('\n'));
    return {
      ...safe, ...origin, source: 'ai', report_status: 'safety_review',
      ...(keep ? {
        issue_area: model.issue_area, problem_summary: model.problem_summary, reason: model.reason,
        ...(!emergency ? {
          observations: input.media.length ? model.observations.filter(item => !unsafeNarrative.test(item)) : [],
          possible_causes: model.possible_causes.filter(item => !unsafeNarrative.test(item)),
          professional_checks: model.professional_checks.filter(item => !unsafeNarrative.test(item)),
          repair_overview: model.repair_overview.filter(item => !unsafeNarrative.test(item)),
          limitations: model.limitations.filter(item => !unsafeNarrative.test(item)),
          service_search: model.service_search,
        } : {}),
      } : {}),
    };
  }
  if (/분석 결과를 (?:정상적으로 )?구조화하지 못|분석 결과의 형식을 확인하지 못|안전 판단 응답을 검증하지 못/.test([model.problem_summary, model.reason].join(' '))) {
    throw new Error('AI 분석 결과를 검증하지 못했습니다. 다시 시도해 주세요.');
  }
  if (unsafeNarrative.test([questions, model.problem_summary, model.reason].join('\n'))) {
    throw new Error('안전 기준에 맞는 분석 결과를 받지 못했습니다. 상담으로 확인해 주세요.');
  }

  const answers = clarificationAnswers(input);
  const alreadyAsked = (question: string) => answers.some(answer => sameQuestion(answer.question, question));
  const canAsk = answers.length <= CORE_PRIOR_TURNS;
  const clarification = pending && canAsk && !alreadyAsked(pending.question) ? pending : null;
  const safetyQuestionPending = !!detectAsHazards(questions).length || hasEmergencySigns(questions);
  const uncertain = input.safety_answer !== 'none' || model.safety_uncertain || safetyQuestionPending || model.risk_level === 'unknown';
  let action = model.recommended_action;
  let status = presentation.manual_status === 'unavailable' && !uncertain && action !== 'needs_more_info'
    ? 'manual_unavailable' as const : reportStatus(model);

  if (status === 'complete' && action === 'expert_required' && presentation.information === 'missing') status = 'insufficient';

  // The Core manual has already passed scope/step validation. Only use the
  // published Supabase fallback when the callback has no complete procedure.
  const manual = model.repair_steps.length > 0 && model.stop_conditions.length > 0;
  const guide = manual ? null : guides.find(item => item.key === model.guide_key &&
    item.status === 'published' && item.reviewed_by && item.reviewed_at && item.steps.length && item.stop_conditions.length) ?? null;
  const materials = action === 'self_repair' && Array.isArray(data.materials) ? texts(data.materials, 10, 160) : [];
  const missingPart = !model.parts.length && !materials.length && model.repair_steps.some(step =>
    /교체(?:합니다|하세요|해\s*주세요)|바꿉니다|바꾸세요|바꿔\s*주세요/.test(step));
  // Keep the existing safety veto across older Market workers that see only the last selection.
  const restrictedAnswer = answers.some(({ value }) => value === 'integrated_light' || value === 'multiple_power_failure');
  // Market normally uses recommended_action. Respect an explicit Core veto as well.
  const diy = 'diy_possible' in data ? data.diy_possible : presentation.diy_possible;
  const blocked = action === 'self_repair' && (diy === false || restrictedAnswer || (manual &&
    [...model.tools, ...model.parts, ...materials, ...model.repair_steps].some(hasForbiddenProcedureText)));
  if (blocked) {
    action = 'expert_required';
    status = 'safety_review';
  } else if (status === 'manual_unavailable' || (action === 'self_repair' && manual && missingPart)) {
    status = 'manual_unavailable';
    if (action === 'self_repair') action = 'needs_more_info';
  } else if (action === 'self_repair' && (uncertain || diy === null || model.repairability === 'unknown')) {
    action = 'needs_more_info';
  } else if (action === 'self_repair' && model.risk_level !== 'low') {
    action = 'complex';
  } else if (action === 'self_repair' && !guide && !manual) {
    action = 'needs_more_info';
    if (!clarification) status = 'manual_unavailable';
  }
  if (action === 'needs_more_info' && !clarification && status === 'complete') status = 'insufficient';

  const undecided = status === 'insufficient' || status === 'manual_unavailable' || action === 'needs_more_info';
  const self = action === 'self_repair';
  const tools = self ? guide?.tools ?? model.tools : [];
  const parts = self ? model.parts.filter(name => !materials.some(item => itemKey(item) === itemKey(name))) : [];
  const risk = safetyQuestionPending && !professional ? 'unknown' : model.risk_level;
  const purchaseAllowed = action === model.recommended_action && !undecided && !uncertain && !blocked &&
    (risk === 'low' || risk === 'medium');
  const { guide_key: _guideKey, ...descriptive } = model;
  const limits = !input.media.length && !model.limitations.some(item => /사진[·/]영상 없이/.test(item))
    ? ['사진·영상 없이 작성한 증상만으로 추정했습니다.', ...model.limitations] : model.limitations;
  return {
    ...descriptive, ...origin, schema_version: AS_ANALYSIS_VERSION, source: 'ai', report_status: status,
    recommended_action: action, safety_uncertain: uncertain, risk_level: risk,
    repairability: blocked || undecided ? 'unknown' : model.repairability,
    observations: input.media.length ? model.observations : [], limitations: limits,
    safe_checks: professional && !uncertain ? model.safe_checks.filter(item => !hasForbiddenSafeCheck(item)) : [],
    professional_checks: professional ? model.professional_checks : [],
    likely_parts: professional && !undecided ? model.likely_parts : [],
    professional_tools: professional && !undecided ? model.professional_tools : [],
    repair_overview: professional && !undecided ? model.repair_overview : [],
    reason: blocked ? '안전 기준상 직접 수리 절차를 제공할 수 없어 전문가 확인을 권장합니다.'
      : status === 'insufficient' && !professional ? '현재 답변만으로는 안전한 작업 범위를 정하기 어렵습니다.' : model.reason,
    follow_up_questions: action === 'needs_more_info' ? [] : model.follow_up_questions.filter((question, index, all) =>
      !alreadyAsked(question) && !all.slice(0, index).some(other => sameQuestion(other, question))),
    clarification: action === 'needs_more_info' ? clarification : null,
    tools, parts, ...(self && materials.length ? { materials } : {}), repair_steps: self ? guide?.steps ?? model.repair_steps : [],
    stop_conditions: self ? guide?.stop_conditions ?? model.stop_conditions : [],
    purchase_search: purchaseAllowed ? filterPurchaseSearch(model.purchase_search, self ? [...tools, ...parts, ...materials] : model.likely_parts) : [],
    service_search: isSearchableAction(action) && isSearchableAction(model.recommended_action) ? model.service_search : [],
    diy_possible: undecided ? null : self, expert_required: undecided ? null : !self,
    guide: self ? guide : null, guide_pending_review: false,
    procedure_source: self ? guide ? 'guide' : 'ai' : 'none',
    safety_warning: self
      ? '실제 상태가 설명과 다르거나 중단 조건에 해당하면 즉시 작업을 멈추고 문의해 주세요.'
      : 'AI 사전 분석은 현장 점검을 대신하지 않습니다. 이상 징후가 있거나 안전이 불확실하면 직접 작업하지 말고 전문가에게 문의하세요.',
  };
}

export const AS_MODEL_SCHEMA = {
  type:
    'object',

  additionalProperties:
    false,

  properties: {
    issue_area: {
      type:
        'string',
    },

    problem_summary: {
      type:
        'string',
    },

    observations: {
      type:
        'array',

      maxItems:
        8,

      items: {
        type:
          'string',
      },
    },

    possible_causes: {
      type:
        'array',

      maxItems:
        8,

      items: {
        type:
          'string',
      },
    },

    hazards: {
      type:
        'array',

      maxItems:
        7,

      items: {
        type:
          'string',

        enum:
          hazardKeys,
      },
    },

    safety_uncertain: {
      type:
        'boolean',
    },

    risk_level: {
      type:
        'string',

      enum: [
        'low',
        'medium',
        'high',
        'unknown',
      ],
    },

    recommended_action: {
      type:
        'string',

      enum:
        Object.keys(
          AS_RESULT_LABELS,
        ),
    },

    repairability: {
      type:
        'string',

      enum: [
        'repair_possible',
        'replacement_possible',
        'unknown',
      ],
    },

    reason: {
      type:
        'string',
    },

    follow_up_questions: {
      type:
        'array',

      maxItems:
        5,

      items: {
        type:
          'string',
      },
    },

    clarification: {
  type: [
    'object',
    'null',
  ],

  additionalProperties:
    false,

  properties: {
    question: {
      type:
        'string',
    },

    options: {
      type:
        'array',

      minItems:
        2,

      maxItems:
        4,

      items: {
        type:
          'object',

        additionalProperties:
          false,

        properties: {
          value: {
            type:
              'string',
          },

          label: {
            type:
              'string',
          },
        },

        required: [
          'value',
          'label',
        ],
      },
    },
  },

  required: [
    'question',
    'options',
  ],
},

    limitations: {
      type:
        'array',

      maxItems:
        8,

      items: {
        type:
          'string',
      },
    },

    safe_checks: {
  type:
    'array',

  maxItems:
    6,

  items: {
    type:
      'string',
  },
},

professional_checks: {
  type:
    'array',

  maxItems:
    8,

  items: {
    type:
      'string',
  },
},

likely_parts: {
  type:
    'array',

  maxItems:
    8,

  items: {
    type:
      'string',
  },
},

professional_tools: {
  type:
    'array',

  maxItems:
    8,

  items: {
    type:
      'string',
  },
},

repair_overview: {
  type:
    'array',

  maxItems:
    5,

  items: {
    type:
      'string',
  },
},



    tools: {
      type:
        'array',

      maxItems:
        10,

      items: {
        type:
          'string',
      },
    },

    parts: {
      type:
        'array',

      maxItems:
        10,

      items: {
        type:
          'string',
      },
    },

    repair_steps: {
      type:
        'array',

      maxItems:
        8,

      items: {
        type:
          'string',
      },
    },

    stop_conditions: {
      type:
        'array',

      maxItems:
        8,

      items: {
        type:
          'string',
      },
    },

    purchase_search: {
      type: 'array',
      maxItems: 6,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          item: {
            type: 'string',
            minLength: 1,
            maxLength: 160,
          },
          store_types: {
            type: 'array',
            minItems: 1,
            maxItems: 4,
            items: {
              type: 'string',
              minLength: 1,
              maxLength: 40,
            },
          },
        },
        required: ['item', 'store_types'],
      },
    },

    service_search: {
      type: 'array',
      maxItems: 4,
      items: {
        type: 'string',
        minLength: 1,
        maxLength: 40,
      },
    },

    guide_key: {
      type: [
        'string',
        'null',
      ],

      enum: [
        ...AS_GUIDE_KEYS,
        null,
      ],
    },
  },

  required: [
  'issue_area',
  'problem_summary',
  'observations',
  'possible_causes',
  'hazards',
  'safety_uncertain',
  'risk_level',
  'recommended_action',
  'repairability',
  'reason',
  'follow_up_questions',
  'limitations',
  'safe_checks',
  'professional_checks',
  'likely_parts',
  'professional_tools',
  'repair_overview',
  'tools',
  'parts',
  'repair_steps',
  'stop_conditions',
  'purchase_search',
  'service_search',
  'guide_key',
],
};

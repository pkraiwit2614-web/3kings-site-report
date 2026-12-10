export type RepairStatus =
  | 'reported'
  | 'accepted'
  | 'scheduled'
  | 'in_progress'
  | 'waiting_parts'
  | 'waiting_access'
  | 'waiting_claim'
  | 'temporary_fix'
  | 'repair_reported'
  | 'closed'
  | 'reopened'
  | 'review'

export type ResponseStatus =
  | 'unknown'
  | 'no_response_observed'
  | 'response_observed'
  | 'accepted'
  | 'schedule_confirmed'
  | 'review'

export type UrgencyLevel = 'urgent' | 'high' | 'normal' | 'low'

export type ResponsibilityParty =
  | 'three_kings'
  | 'original_contractor'
  | 'hotel'
  | 'vendor_warranty'
  | 'pending_review'

export interface HotelMaintenanceMessage {
  message_key: string
  source_kind: string
  event_at: string
  message_type: string
  message_text: string | null
  quoted_message_id: string | null
  withdrawn_at: string | null
  link_type?: string
}

export interface HotelMaintenanceTicket {
  ticket_id: string
  case_key: string
  location: string | null
  building: string | null
  category: string
  title: string
  details: string | null
  urgency: UrgencyLevel
  responsibility: ResponsibilityParty
  assigned_team: string | null
  assigned_headcount: number | null
  handoff_reason: string | null
  site_inspection_notes: string | null
  before_evidence_url: string | null
  after_evidence_url: string | null
  reported_at: string
  repair_status: RepairStatus
  response_status: ResponseStatus
  first_response_at: string | null
  scheduled_at: string | null
  repair_reported_at: string | null
  closed_at: string | null
  closure_evidence: string | null
  followup_count: number
  last_followup_at: string | null
  updated_at: string
  messages: HotelMaintenanceMessage[]
}

export interface HotelMaintenanceReviewItem {
  message_key: string
  review_state: 'pending' | 'proposed' | 'approved' | 'rejected' | 'withdrawn' | 'error'
  proposed_fields: Record<string, unknown> | null
  matched_ticket_id: string | null
  match_confidence: number | null
  reason: string | null
  ai_provider: string | null
  ai_model: string | null
  retry_count: number
  last_error: string | null
  processed_at: string | null
  created_at: string
  decided_at: string | null
  decision_note: string | null
  event_at: string
  message_type: string
  message_text: string | null
  quoted_message_id: string | null
  withdrawn_at: string | null
}

export interface HotelMaintenanceSnapshot {
  canManage: boolean
  generated_at: string
  source_status: {
    line_enabled: boolean
    outbound_approved: boolean
    sources_count: number
  }
  counts: {
    tickets: number
    messages: number
    links: number
    review_queue_open: number
    review_queue_total: number
    closed_tickets: number
    no_response: number
    urgent_or_high: number
    scheduled: number
    repair_reported: number
  }
  tickets: HotelMaintenanceTicket[]
  review_queue: HotelMaintenanceReviewItem[]
}

export const CATEGORY_LABELS: Record<string, string> = {
  electrical: 'งานไฟฟ้า (Electrical)',
  plumbing: 'งานประปา / สุขาภิบาล (Plumbing)',
  plumbing_joinery: 'งานประปา + งานไม้/เฟอร์นิเจอร์',
  hvac: 'งานระบบแอร์ (HVAC)',
  joinery: 'งานไม้ / ประตู / เฟอร์นิเจอร์',
  finishing: 'งานสถาปัตย์ / เก็บงาน (Finishing)',
  appliance: 'เครื่องใช้ไฟฟ้า (Appliance)',
  glass: 'งานกระจก / อลูมิเนียม (Glass)',
  investigation: 'งานตรวจสอบสาเหตุ (Investigation)',
  unknown: 'รอจำแนกประเภท'
}

export const REPAIR_STATUS_LABELS: Record<RepairStatus, string> = {
  reported: 'แจ้งใหม่',
  accepted: 'รับงานแล้ว',
  scheduled: 'มีวันนัดหมาย',
  in_progress: 'กำลังดำเนินการ',
  waiting_parts: 'รออะไหล่ / วัสดุ',
  waiting_access: 'รอเข้าห้อง',
  waiting_claim: 'รอเคลม / ผู้จำหน่าย',
  temporary_fix: 'แก้ไขชั่วคราว',
  repair_reported: 'แจ้งซ่อมแล้ว (รอตรวจรับ)',
  closed: 'ปิดงานแล้ว (ยืนยันหลักฐาน)',
  reopened: 'เปิดงานซ้ำ',
  review: 'รอตรวจสอบ'
}

export const RESPONSE_STATUS_LABELS: Record<ResponseStatus, string> = {
  unknown: 'ไม่ระบุ',
  no_response_observed: 'ยังไม่พบการตอบรับ',
  response_observed: 'มีการตอบรับแล้ว',
  accepted: 'ยืนยันรับงาน',
  schedule_confirmed: 'ยืนยันวันนัดหมายแล้ว',
  review: 'รอตรวจสอบการตอบรับ'
}

export const URGENCY_LABELS: Record<UrgencyLevel, string> = {
  urgent: 'เร่งด่วนมาก',
  high: 'เร่งด่วน',
  normal: 'ปกติ',
  low: 'ไม่เร่งด่วน'
}

export const RESPONSIBILITY_LABELS: Record<ResponsibilityParty, string> = {
  three_kings: '3 Kings',
  original_contractor: 'ผู้รับเหมาเดิม',
  hotel: 'โรงแรม',
  vendor_warranty: 'ผู้จำหน่าย / งานเคลมประกัน',
  pending_review: 'รอตรวจสอบความรับผิดชอบ'
}

export function formatBangkokDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return new Intl.DateTimeFormat('th-TH', {
    timeZone: 'Asia/Bangkok',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(d)
}

export function formatDurationBetween(startIso: string | null | undefined, endIso?: string | null): string {
  if (!startIso) return '—'
  const s = new Date(startIso).getTime()
  const e = endIso ? new Date(endIso).getTime() : Date.now()
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return '—'
  const mins = Math.floor((e - s) / 60000)
  if (mins < 60) return `${mins} นาที`
  const hrs = Math.floor(mins / 60)
  if (hrs < 48) return `${hrs} ชม.`
  const days = Math.floor(hrs / 24)
  const remHrs = hrs % 24
  return remHrs > 0 ? `${days} วัน ${remHrs} ชม.` : `${days} วัน`
}

/**
 * Parses standard LINE chat export (.txt) or JSON array into reconciliation items.
 * Never persists sender names or raw PII — extracts only event_at and text.
 */
export function parseRawLineExport(raw: string): Array<{ event_at: string; text: string; message_type: string }> {
  const trimmed = (raw || '').trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed)
      if (Array.isArray(arr)) {
        return arr
          .filter((x) => x && typeof x.text === 'string' && x.text.trim() && typeof x.event_at === 'string')
          .map((x) => ({
            event_at: x.event_at,
            text: String(x.text).trim().slice(0, 10000),
            message_type: typeof x.message_type === 'string' ? x.message_type : 'text'
          }))
      }
    } catch {
      return []
    }
  }

  const lines = trimmed.split(/\r?\n/)
  const results: Array<{ event_at: string; text: string; message_type: string }> = []
  let currentDate = ''
  for (const line of lines) {
    const dateMatch = line.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})/) || line.match(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+(\d{1,2})\/(\d{1,2})\/(\d{4})/i)
    if (dateMatch) {
      if (dateMatch[1].length === 4) {
        currentDate = `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`
      } else {
        currentDate = `${dateMatch[3]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[1].padStart(2, '0')}`
      }
      continue
    }
    const msgMatch = line.match(/^(\d{1,2}:\d{2})\t[^\t]+\t(.+)$/)
    if (msgMatch && currentDate) {
      const time = msgMatch[1].padStart(5, '0')
      const text = msgMatch[2].trim()
      if (text) {
        results.push({
          event_at: `${currentDate}T${time}:00+07:00`,
          text: text.slice(0, 10000),
          message_type: 'text'
        })
      }
    }
  }
  return results
}

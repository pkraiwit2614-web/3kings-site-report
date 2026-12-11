'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import PageHeader from '@/components/PageHeader'
import useAccessRole from '@/components/useAccessRole'
import { canAccessHotelMaintenance, canManageHotelMaintenance } from '@/lib/accessControl'
import { getSupabase } from '@/lib/supabase'
import {
  CATEGORY_LABELS,
  REPAIR_STATUS_LABELS,
  RESPONSE_STATUS_LABELS,
  RESPONSIBILITY_LABELS,
  URGENCY_LABELS,
  formatBangkokDateTime,
  formatDurationBetween,
  parseRawLineExport,
  type HotelMaintenanceReviewItem,
  type HotelMaintenanceSnapshot,
  type HotelMaintenanceTicket,
  type RepairStatus,
  type ResponseStatus
} from '@/lib/hotelMaintenance'

type QuickFilter = 'all' | 'open' | 'no_response' | 'urgent' | 'scheduled' | 'repair_reported' | 'closed'
type ActiveTab = 'register' | 'review_queue' | 'report'
type ReviewDecision = 'approve_new' | 'approve_link' | 'reject'
const REVIEW_ACTION_LABELS: Record<ReviewDecision, string> = {
  approve_new: 'สร้าง Ticket ใหม่',
  approve_link: 'ผูกกับ Ticket เดิม',
  reject: 'ไม่เกี่ยวข้อง / ปฏิเสธ'
}
const REVIEW_LINK_TYPES: Record<string, string> = {
  followup_candidate: 'followup',
  response_candidate: 'response',
  appointment_candidate: 'appointment',
  repair_report_candidate: 'repair_report'
}

function reviewFields(item: HotelMaintenanceReviewItem): Record<string, string> {
  const p = item.proposed_fields || {}
  return {
    location: typeof p.location === 'string' ? p.location : '',
    building: typeof p.building === 'string' ? p.building : '',
    category: typeof p.category === 'string' ? p.category : 'unknown',
    urgency: typeof p.urgency === 'string' ? p.urgency : 'normal',
    title: typeof p.summary === 'string' && p.summary.trim() ? p.summary : (item.message_text || 'แจ้งซ่อมจาก LINE').slice(0,120),
    details: item.message_text || (typeof p.summary === 'string' ? p.summary : '')
  }
}
function reviewSuggestion(item: HotelMaintenanceReviewItem): ReviewDecision | '' {
  const action = String(item.proposed_fields?.action || '')
  if (item.review_state !== 'proposed' || item.withdrawn_at) return ''
  if (item.matched_ticket_id && REVIEW_LINK_TYPES[action]) return 'approve_link'
  if (action === 'new_candidate' && !item.matched_ticket_id && item.message_type === 'text') return 'approve_new'
  if (action === 'unrelated') return 'reject'
  return ''
}
function reviewPriority(item: HotelMaintenanceReviewItem) {
  const urgency = item.proposed_fields?.urgency
  return urgency === 'urgent' ? 0 : urgency === 'high' ? 1 : 2
}

function statusBadgeStyle(status: RepairStatus): string {
  if (status === 'closed') return 'bg-emerald-100 text-emerald-800 border-emerald-200'
  if (status === 'repair_reported') return 'bg-sky-100 text-sky-800 border-sky-200'
  if (status === 'scheduled' || status === 'in_progress') return 'bg-indigo-100 text-indigo-800 border-indigo-200'
  if (status === 'waiting_claim' || status === 'waiting_parts' || status === 'waiting_access') return 'bg-amber-100 text-amber-800 border-amber-200'
  if (status === 'temporary_fix' || status === 'review' || status === 'reopened') return 'bg-orange-100 text-orange-800 border-orange-200'
  return 'bg-rose-50 text-rose-800 border-rose-200'
}

function responseBadgeStyle(status: ResponseStatus): string {
  if (status === 'schedule_confirmed' || status === 'accepted') return 'bg-emerald-50 text-emerald-700 border-emerald-200'
  if (status === 'response_observed') return 'bg-blue-50 text-blue-700 border-blue-200'
  if (status === 'no_response_observed') return 'bg-rose-100 text-rose-800 border-rose-200'
  return 'bg-slate-100 text-slate-700 border-slate-200'
}

export default function HotelMaintenanceDashboard() {
  const [snapshot, setSnapshot] = useState<HotelMaintenanceSnapshot | null>(null)
  const {role,ready} = useAccessRole()
  const canView = ready && canAccessHotelMaintenance(role)
  const canManage = canView && snapshot?.canManage === true && canManageHotelMaintenance(role)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<ActiveTab>('register')

  // Filters
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all')
  const [search, setSearch] = useState('')
  const [buildingFilter, setBuildingFilter] = useState('all')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [responsibilityFilter, setResponsibilityFilter] = useState('all')

  // Ticket detail modal
  const [selectedTicket, setSelectedTicket] = useState<HotelMaintenanceTicket | null>(null)
  const [editForm, setEditForm] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null)

  // Review queue decision state
  const [reviewBusy, setReviewBusy] = useState<string | null>(null)
  const [linkTargetByKey, setLinkTargetByKey] = useState<Record<string, string>>({})
  const [linkTypeByKey, setLinkTypeByKey] = useState<Record<string, string>>({})
  const [reviewSelected, setReviewSelected] = useState<Record<string, boolean>>({})
  const [reviewDecisions, setReviewDecisions] = useState<Record<string, ReviewDecision | ''>>({})
  const [reviewEdits, setReviewEdits] = useState<Record<string, Record<string, string>>>({})
  const [reviewSearch, setReviewSearch] = useState('')
  const [reviewFeedback, setReviewFeedback] = useState('')
  const reviewLock = useRef(false)
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchConfirm, setBatchConfirm] = useState(false)

  // Raw LINE Export Reconciliation modal
  const [showReconcile, setShowReconcile] = useState(false)
  const [reconcileBatch, setReconcileBatch] = useState('')
  const [reconcileRaw, setReconcileRaw] = useState('')
  const [reconcileBusy, setReconcileBusy] = useState(false)
  const [reconcileResult, setReconcileResult] = useState<string | null>(null)

  const getToken = useCallback(async () => {
    const supabase = getSupabase()
    const { data } = await supabase.auth.getSession()
    return data.session?.access_token || ''
  }, [])

  const loadSnapshot = useCallback(async () => {
    if (!canView) { setSnapshot(null); setLoading(false); return }
    setLoading(true)
    setError(null)
    try {
      const token = await getToken()
      if (!token) throw new Error('กรุณาเข้าสู่ระบบก่อนใช้งาน')
      const res = await fetch('/api/hotel-maintenance', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store'
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
      setSnapshot(data as HotelMaintenanceSnapshot)
    } catch (e) {
      setSnapshot(null)
      setSelectedTicket(null)
      setShowReconcile(false)
      setError(e instanceof Error ? e.message : 'ไม่สามารถโหลดข้อมูล Hotel Maintenance ได้')
    } finally {
      setLoading(false)
    }
  }, [getToken,canView])

  useEffect(() => {
    void loadSnapshot()
  }, [loadSnapshot])

  const openTicketModal = (ticket: HotelMaintenanceTicket) => {
    setSelectedTicket(ticket)
    setSaveFeedback(null)
    setEditForm({
      building: ticket.building || '',
      location: ticket.location || '',
      category: ticket.category || 'unknown',
      urgency: ticket.urgency || 'normal',
      responsibility: ticket.responsibility || 'pending_review',
      assigned_team: ticket.assigned_team || '',
      assigned_headcount: ticket.assigned_headcount !== null && ticket.assigned_headcount !== undefined ? String(ticket.assigned_headcount) : '',
      handoff_reason: ticket.handoff_reason || '',
      scheduled_at: ticket.scheduled_at ? new Date(ticket.scheduled_at).toISOString().slice(0, 16) : '',
      response_status: ticket.response_status || 'unknown',
      repair_status: ticket.repair_status || 'reported',
      site_inspection_notes: ticket.site_inspection_notes || '',
      before_evidence_url: ticket.before_evidence_url || '',
      after_evidence_url: ticket.after_evidence_url || '',
      closure_evidence: ticket.closure_evidence || ''
    })
  }

  const saveTicket = async () => {
    if (!selectedTicket || !canManage) return
    if (editForm.repair_status === 'closed' && !editForm.closure_evidence.trim()) {
      setSaveFeedback('ห้ามปิดงานโดยไม่มีหลักฐานการตรวจรับ กรุณาระบุหลักฐานการปิดงานก่อน')
      return
    }
    setSaving(true)
    setSaveFeedback(null)
    try {
      const token = await getToken()
      const payload = {
        building: editForm.building,
        location: editForm.location,
        category: editForm.category,
        urgency: editForm.urgency,
        responsibility: editForm.responsibility,
        assigned_team: editForm.assigned_team,
        assigned_headcount: editForm.assigned_headcount === '' ? null : Number(editForm.assigned_headcount),
        handoff_reason: editForm.handoff_reason,
        scheduled_at: editForm.scheduled_at ? new Date(editForm.scheduled_at).toISOString() : null,
        response_status: editForm.response_status,
        repair_status: editForm.repair_status,
        site_inspection_notes: editForm.site_inspection_notes,
        before_evidence_url: editForm.before_evidence_url,
        after_evidence_url: editForm.after_evidence_url,
        closure_evidence: editForm.closure_evidence
      }
      const res = await fetch(`/api/hotel-maintenance/tickets/${selectedTicket.ticket_id}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify(payload)
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
      await loadSnapshot()
      setSelectedTicket(null)
    } catch (e) {
      setSaveFeedback(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ')
    } finally {
      setSaving(false)
    }
  }

  const getDecision = (item: HotelMaintenanceReviewItem): ReviewDecision | '' =>
    reviewDecisions[item.message_key] ?? reviewSuggestion(item)

  const sendReviewDecision = async (item: HotelMaintenanceReviewItem, decision: ReviewDecision, token: string) => {
    if (!canManage || !token || item.withdrawn_at) throw new Error('ไม่มีสิทธิ์ หรือข้อความถูกถอนแล้ว')
    const fields = { ...reviewFields(item), ...reviewEdits[item.message_key] }
    const targetTicketId = linkTargetByKey[item.message_key] ?? item.matched_ticket_id ?? ''
    const linkType = linkTypeByKey[item.message_key] ?? REVIEW_LINK_TYPES[String(item.proposed_fields?.action || '')] ?? 'followup'
    if (decision === 'approve_link' && !targetTicketId) throw new Error('กรุณาเลือก Ticket เป้าหมายก่อนผูกข้อความ')
    if (decision === 'approve_new' && (!fields.title.trim() || !fields.location.trim())) throw new Error('กรุณาระบุห้อง/พื้นที่และหัวข้องานก่อนสร้าง Ticket')
    const res = await fetch('/api/hotel-maintenance/review', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message_key: item.message_key,
        decision,
        ticket_id: decision === 'approve_link' ? targetTicketId : null,
        link_type: linkType,
        new_ticket: decision === 'approve_new' ? {
          location: fields.location.trim() || null,
          building: fields.building.trim() || null,
          category: fields.category || 'unknown',
          urgency: fields.urgency || 'normal',
          title: fields.title.trim(),
          details: fields.details
        } : null
      })
    })
    const data = await res.json()
    if (!res.ok || data?.ok !== true) throw new Error(data?.error || `HTTP ${res.status}`)
  }

  const clearReviewed = (keys: string[]) => {
    setReviewSelected(prev => {
      const next = {...prev}
      keys.forEach(key => delete next[key])
      return next
    })
  }

  const decideReview = async (item: HotelMaintenanceReviewItem, decision: ReviewDecision) => {
    if (!canManage || reviewLock.current) return
    reviewLock.current = true
    setReviewBusy(item.message_key)
    setReviewFeedback('')
    try {
      await sendReviewDecision(item, decision, await getToken())
      clearReviewed([item.message_key])
      setReviewFeedback('บันทึกผลการตรวจสอบ 1 รายการแล้ว')
    } catch (e) {
      setReviewFeedback(e instanceof Error ? e.message : 'ไม่สามารถดำเนินการได้')
    } finally {
      await loadSnapshot()
      setReviewBusy(null)
      reviewLock.current = false
    }
  }

  const runBatchReview = async () => {
    if (!canManage || reviewLock.current || !batchConfirm) return
    const items = openQueueItems.filter(item => reviewSelected[item.message_key])
    if (!items.length) return
    const plans = items.map(item => ({item, decision: getDecision(item)}))
    // Validate the complete selection before sending any request.
    const newRooms = new Set<string>()
    for (const {item, decision} of plans) {
      const fields = {...reviewFields(item), ...reviewEdits[item.message_key]}
      if (!decision || item.withdrawn_at || item.review_state !== 'proposed') {
        setReviewFeedback('มีรายการที่ยังไม่พร้อม กรุณาตรวจสอบทีละรายการ')
        return
      }
      if (decision === 'approve_link' && !(linkTargetByKey[item.message_key] ?? item.matched_ticket_id)) {
        setReviewFeedback('กรุณาเลือก Ticket เดิมให้ครบก่อนอนุมัติหลายรายการ')
        return
      }
      if (decision === 'approve_new') {
        const room = fields.location.trim().toUpperCase()
        if (!room || !fields.title.trim() || item.matched_ticket_id || newRooms.has(room)) {
          setReviewFeedback('พบงานใหม่ที่ห้องซ้ำ มี Ticket ที่ AI จับคู่ หรือข้อมูลไม่ครบ กรุณาตรวจสอบรายการนั้นแยกก่อน')
          return
        }
        newRooms.add(room)
      }
    }
    reviewLock.current = true
    setBatchBusy(true)
    setBatchConfirm(false)
    setReviewFeedback('')
    const done: string[] = []
    try {
      const token = await getToken()
      for (const {item, decision} of plans) {
        if (!decision) break
        await sendReviewDecision(item, decision, token)
        done.push(item.message_key)
      }
      setReviewFeedback(`บันทึกสำเร็จ ${done.length}/${plans.length} รายการ`)
    } catch (e) {
      setReviewFeedback(`บันทึกสำเร็จ ${done.length}/${plans.length} รายการ · หยุดเมื่อพบข้อผิดพลาด: ${e instanceof Error ? e.message : 'ไม่ทราบสาเหตุ'} กรุณาตรวจผลล่าสุดก่อนลองอีกครั้ง`)
    } finally {
      clearReviewed(done)
      await loadSnapshot()
      setBatchBusy(false)
      reviewLock.current = false
    }
  }

  const runReconcileImport = async () => {
    if (!canManage) return
    const parsed = parseRawLineExport(reconcileRaw)
    if (parsed.length === 0) {
      setReconcileResult('ไม่พบข้อความที่ถูกต้อง (รองรับไฟล์ Export LINE .txt หรือ JSON array ที่มี event_at และ text)')
      return
    }
    setReconcileBusy(true)
    setReconcileResult(null)
    try {
      const token = await getToken()
      const res = await fetch('/api/hotel-maintenance/reconcile', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          batch_id: reconcileBatch || `export-${new Date().toISOString().slice(0, 10)}`,
          messages: parsed
        })
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
      setReconcileResult(`นำเข้าสำเร็จ: ใหม่ ${data.inserted} รายการ | ซ้ำ (ข้าม) ${data.duplicates} | ไม่สมบูรณ์ ${data.invalid} (คง Ticket ID เดิมทั้งหมดและส่งรายการใหม่เข้า Review Queue)`)
      await loadSnapshot()
    } catch (e) {
      setReconcileResult(e instanceof Error ? e.message : 'นำเข้าไม่สำเร็จ')
    } finally {
      setReconcileBusy(false)
    }
  }

  const filteredTickets = useMemo(() => {
    const list = snapshot?.tickets || []
    const q = search.trim().toLowerCase()
    return list.filter((t) => {
      if (quickFilter === 'open' && t.repair_status === 'closed') return false
      if (quickFilter === 'no_response' && (t.repair_status === 'closed' || t.response_status !== 'no_response_observed')) return false
      if (quickFilter === 'urgent' && (t.repair_status === 'closed' || !['urgent', 'high'].includes(t.urgency))) return false
      if (quickFilter === 'scheduled' && t.repair_status !== 'scheduled' && !t.scheduled_at) return false
      if (quickFilter === 'repair_reported' && t.repair_status !== 'repair_reported') return false
      if (quickFilter === 'closed' && t.repair_status !== 'closed') return false
      if (buildingFilter !== 'all' && (t.building || 'ไม่ระบุ') !== buildingFilter) return false
      if (categoryFilter !== 'all' && t.category !== categoryFilter) return false
      if (responsibilityFilter !== 'all' && t.responsibility !== responsibilityFilter) return false
      if (q) {
        const hay = `${t.case_key} ${t.location || ''} ${t.building || ''} ${t.title} ${t.details || ''} ${t.assigned_team || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [snapshot, quickFilter, buildingFilter, categoryFilter, responsibilityFilter, search])

  const groupedByCategory = useMemo(() => {
    const map = new Map<string, HotelMaintenanceTicket[]>()
    for (const t of filteredTickets) {
      const k = t.category || 'unknown'
      const arr = map.get(k) || []
      arr.push(t)
      map.set(k, arr)
    }
    return Array.from(map.entries())
  }, [filteredTickets])

  const openQueueItems = useMemo(
    () => (snapshot?.review_queue || []).filter((q) => ['pending', 'proposed', 'error'].includes(q.review_state) && !q.withdrawn_at).sort((a,b) => reviewPriority(a)-reviewPriority(b) || (a.matched_ticket_id || a.message_key).localeCompare(b.matched_ticket_id || b.message_key) || a.event_at.localeCompare(b.event_at)),
    [snapshot]
  )

  const shownQueue = openQueueItems.filter(q => {
    const term = reviewSearch.trim().toLowerCase()
    return !term || [q.message_text, q.proposed_fields?.location, q.proposed_fields?.summary, q.proposed_fields?.category, snapshot?.tickets.find(t => t.ticket_id === q.matched_ticket_id)?.case_key].some(v => String(v || '').toLowerCase().includes(term))
  })
  const selectedQueue = openQueueItems.filter(q => reviewSelected[q.message_key])
  const reviewDisabled = batchBusy || !!reviewBusy || loading
  const selectableQueue = shownQueue.filter(q => q.review_state === 'proposed' && !!getDecision(q))

  if (!ready) return <p>กำลังตรวจสอบสิทธิ์…</p>
  if (!canView) return <p role="alert">ไม่มีสิทธิ์เข้าถึง Hotel Maintenance</p>

  return (
    <div className="hm-page stack-lg">
      <style>{`
        @media screen {
          .hm-page .hm-actions {display:flex;gap:8px;flex-wrap:wrap;align-items:center}
          .hm-page .hm-kpis {display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:10px}
          .hm-page .hm-kpis button {text-align:left;padding:12px;cursor:pointer;min-width:0}
          .hm-page .hm-kpis button[aria-pressed=true],.hm-page .hm-tabs button[aria-pressed=true] {outline:2px solid var(--navy-3);outline-offset:-2px}
          .hm-page .hm-tabs {display:flex;gap:6px;flex-wrap:wrap}
          .hm-page .hm-filters {display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px}
          .hm-page .hm-filters input,.hm-page .hm-filters select {min-width:140px;max-width:100%;flex:1}
          .hm-page .hm-table {max-height:65vh;overflow:auto;border:1px solid var(--line);border-radius:12px}
          .hm-page .hm-table table {border-collapse:separate;border-spacing:0;min-width:820px}
          .hm-page .hm-table th {position:sticky;top:0;z-index:2;background:#eef3f8;color:#40536d}
          .hm-page .hm-table td {font-size:12px;line-height:1.45}
          .hm-page .hm-table td div+div {margin-top:3px}
          .hm-page .hm-table-hint {display:none}
          .hm-page .hm-urgency {font-weight:800;display:block;margin-top:4px}
          .hm-page .hm-urgency[data-urgency=urgent] {color:#b42318}
          .hm-page .hm-urgency[data-urgency=high] {color:#a65a08}
          .hm-page .hm-urgency[data-urgency=normal] {color:#334155}
          .hm-page .hm-urgency[data-urgency=low] {color:#667085}
          @media(max-width:760px){
            /* Follow the site's shared mobile PageHeader, panel, KPI and table-wrap patterns.
               Explicit scoped rules are needed: this app does not compile Tailwind utility classes. */
            .hm-page {width:100%;max-width:100%;min-width:0;grid-template-columns:minmax(0,1fr);gap:12px;overflow-wrap:anywhere}
            .hm-page > *, .hm-page .stack > *, .hm-page .panel > * {min-width:0;max-width:100%}
            .hm-page .page-header {display:flex;flex-direction:column;align-items:stretch;gap:10px;margin-bottom:0}
            .hm-page .page-header h1 {font-size:22px;line-height:1.25}
            .hm-page .page-header p {font-size:12px;line-height:1.5}
            .hm-page .page-header .hm-actions {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
            .hm-page .page-header .hm-actions > :first-child {grid-column:1/-1;background:var(--navy);color:white;border-color:var(--navy)}
            .hm-page .button,.hm-page .hm-actions button,.hm-page .hm-review-controls button,.hm-page .hm-modal-actions button {min-width:0;max-width:100%;min-height:40px;font-size:12px;line-height:1.35;white-space:normal;overflow-wrap:anywhere}
            .hm-page .hm-kpis {grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
            .hm-page .hm-kpis .kpi {padding:12px;min-width:0}
            .hm-page .hm-kpis .kpi span {font-size:11px;line-height:1.4;white-space:normal}
            .hm-page .hm-kpis .kpi b {font-size:24px}
            .hm-page .hm-tabs {display:flex;flex-wrap:nowrap;max-width:100%;width:100%;overflow-x:auto;gap:4px;padding:4px;background:var(--surface);border:1px solid var(--line);border-radius:12px;overscroll-behavior-x:contain}
            .hm-page .hm-tabs button {flex:1 0 auto;padding:9px 12px;min-height:40px;border:0;box-shadow:none;border-radius:8px;white-space:nowrap}
            .hm-page .hm-tabs button[aria-pressed=true] {background:var(--navy);color:white;outline:none}
            .hm-page .panel {padding:12px;border-radius:14px}
            .hm-page .hm-filters {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:0}
            .hm-page .hm-filters input {grid-column:1/-1;width:100%;min-width:0}
            .hm-page .hm-filters select {min-width:0;width:100%}
            .hm-page .hm-actions > *, .hm-page .hm-review-controls > * {min-width:0;max-width:100%}
            .hm-page .hm-table {width:100%;max-width:100%;min-width:0;max-height:60vh;overflow:auto;overscroll-behavior-x:contain}
            .hm-page .hm-table table {min-width:820px;width:100%}
            .hm-page .hm-table table thead th {background:#173f6a;color:#fff}
            .hm-page .hm-table td {overflow-wrap:normal}
            .hm-page .hm-table td:nth-child(3) {min-width:200px;overflow-wrap:anywhere}
            .hm-page .hm-table-hint {display:block;font-size:11px;color:var(--muted);margin:0}
            .hm-page .hm-review-search {display:grid;grid-template-columns:minmax(0,1fr)}
            .hm-page .hm-review-batch .hm-actions {display:grid;grid-template-columns:minmax(0,1fr)}
            .hm-page .hm-review-list {display:grid;gap:10px;min-width:0}
            .hm-page .hm-review-card {display:grid;gap:10px;min-width:0;background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:12px}
            .hm-page .hm-review-meta {display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:11px;min-width:0}
            .hm-page .hm-review-meta input[type=checkbox] {width:20px;height:20px;flex:0 0 auto;margin:0 4px 0 0}
            .hm-page .hm-review-message {white-space:pre-wrap;overflow-wrap:anywhere;background:var(--surface-2);border:1px solid var(--line);border-radius:10px;padding:10px;font-size:13px;line-height:1.5}
            .hm-page .hm-review-proposal {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;background:var(--blue-soft);border:1px solid var(--line);border-radius:10px;padding:10px;font-size:12px}
            .hm-page .hm-review-proposal > :last-child {grid-column:1/-1}
            .hm-page .hm-review-edit {display:flex!important;flex-direction:column!important;gap:8px;margin-top:8px}
            .hm-page .hm-review-edit label {display:grid;gap:4px;font-size:12px;min-width:0;grid-column:1/-1}
            .hm-page .hm-review-card fieldset > label {display:grid;gap:5px;font-size:12px}
            .hm-page .hm-review-controls {display:grid;grid-template-columns:minmax(0,1fr);gap:8px;border-top:1px solid var(--line);padding-top:10px}
            .hm-page .hm-review-controls button {margin:0;border:1px solid var(--line);border-radius:10px;background:var(--surface);color:var(--navy);font-weight:700;padding:8px}
            .hm-page .hm-review-controls button:first-child {background:var(--green-soft);color:var(--green)}
            .hm-page .hm-review-controls button:last-child {background:var(--red-soft);color:var(--red)}
            .hm-page input:not([type=checkbox]):not([type=radio]),.hm-page select,.hm-page textarea {width:100%;min-width:0;max-width:100%;font-size:16px;min-height:40px;border:1px solid #d8d2c7;border-radius:10px;background:var(--surface);color:var(--text);padding:8px 10px;margin:0;box-sizing:border-box}
            .hm-page .hm-summary {display:grid;gap:10px}
            .hm-page .hm-summary-group {border:1px solid var(--line);border-radius:14px;overflow:hidden;background:var(--surface)}
            .hm-page .hm-summary-heading {display:flex;justify-content:space-between;gap:8px;background:var(--navy);color:white;padding:10px;font-size:12px}
            .hm-page .hm-summary-item {display:grid;gap:6px;padding:10px;border-bottom:1px solid var(--line);font-size:12px}
            .hm-page .hm-summary-item > div {display:flex;flex-wrap:wrap;gap:6px;align-items:center}
            .hm-page .hm-modal {position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;background:rgba(16,32,56,.55);padding:12px 12px calc(12px + env(safe-area-inset-bottom));overflow:auto}
            .hm-page .hm-modal-panel {display:grid;gap:12px;width:100%;min-width:0;max-width:100%;max-height:calc(100dvh - 24px - env(safe-area-inset-bottom));overflow-y:auto;overscroll-behavior:contain;background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:14px;box-shadow:var(--shadow)}
            .hm-page .hm-modal-header {display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
            .hm-page .hm-modal-header h2 {font-size:16px;margin:0;overflow-wrap:anywhere}
            .hm-page .hm-modal-header button {flex:0 0 auto;min-width:40px;min-height:40px;border:1px solid var(--line);border-radius:10px;background:var(--surface)}
            .hm-page .hm-modal-panel fieldset {display:flex!important;flex-direction:column!important;gap:10px;min-width:0;width:100%}
            .hm-page .hm-modal-panel fieldset > div {min-width:0;width:100%;max-width:100%;flex:none}
            .hm-page .hm-modal-panel label {display:block;font-size:12px;margin-bottom:4px}
            .hm-page .hm-modal-actions {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;position:sticky;bottom:0;background:var(--surface);padding:8px 0}
            .hm-page .hm-modal-actions button {border:1px solid var(--line);border-radius:10px;padding:8px;background:var(--surface);color:var(--navy);font-weight:700}
            .hm-page .hm-modal-actions button:last-child {background:var(--navy);color:white}
            .hm-page .hm-modal-actions button:disabled {opacity:.5}
          }
        }
        @media print {
          @page { size: A4 landscape; margin: 10mm; }
          .no-print { display: none !important; }
          .print-only { display: block !important; }
          body { background: #fff !important; color: #000 !important; font-size: 11px; }
          table { border-collapse: collapse; width: 100%; }
          th, td { border: 1px solid #334155; padding: 4px 6px; text-align: left; vertical-align: top; }
        }
        @media screen {
          .print-only { display: none; }
        }
      `}</style>

      {/* Header: same page style as Defect Report */}
      <div className="no-print">
        <PageHeader title="Hotel Maintenance" subtitle={`ทะเบียนติดตามงานแจ้งซ่อมโรงแรม · อัปเดต ${formatBangkokDateTime(snapshot?.generated_at)}`} action={
          <div className="hm-actions">
            <button type="button" className="button" onClick={() => setTab('review_queue')} disabled={reviewDisabled}>รออนุมัติ ({openQueueItems.length})</button>
            <button type="button" className="button" onClick={() => window.print()}>พิมพ์ / PDF</button>
            <button type="button" className="button" onClick={() => void loadSnapshot()} disabled={reviewDisabled}>{loading ? 'กำลังโหลด...' : 'รีเฟรช'}</button>
          </div>
        } />
      </div>

      {error && (
        <div className="no-print p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm">
          เกิดข้อผิดพลาด: {error}
        </div>
      )}

      {/* KPI Cards */}
      {snapshot && (
        <div className="no-print hm-kpis">
          {[
            { key: 'all', label: 'งานทั้งหมด', value: snapshot.counts.tickets, cls: 'border-slate-200 bg-white' },
            { key: 'open', label: 'งานค้างทั้งหมด', value: snapshot.counts.tickets - snapshot.counts.closed_tickets, cls: 'border-amber-200 bg-amber-50/50' },
            { key: 'no_response', label: 'ยังไม่ตอบรับ', value: snapshot.counts.no_response, cls: 'border-rose-200 bg-rose-50/60' },
            { key: 'urgent', label: 'เร่งด่วน', value: snapshot.counts.urgent_or_high, cls: 'border-red-200 bg-red-50/60' },
            { key: 'repair_reported', label: 'แจ้งซ่อมแล้ว รอตรวจ', value: snapshot.counts.repair_reported, cls: 'border-sky-200 bg-sky-50/60' },
            { key: 'closed', label: 'ปิดงานแล้ว', value: snapshot.counts.closed_tickets, cls: 'border-emerald-200 bg-emerald-50/50' },
          ].map((card) => (
            <button
              key={card.key}
              type="button"
              onClick={() => {
                setTab('register')
                setQuickFilter(card.key as QuickFilter)
              }}
              className="kpi"
              aria-pressed={tab === 'register' && quickFilter === card.key}
            >
              <span>{card.label}</span>
              <b>{card.value}</b>
            </button>
          ))}
        </div>
      )}

      {/* Tabs */}
      <div className="no-print hm-tabs">
        {[
          { id: 'register', label: `ทะเบียนงานแจ้งซ่อม (${filteredTickets.length})` },
          { id: 'review_queue', label: `รอตรวจสอบ (${openQueueItems.length})` },
          { id: 'report', label: 'รายงานสรุป' }
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as ActiveTab)}
            className="button"
            aria-pressed={tab === t.id}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: REGISTER */}
      {tab === 'register' && (
        <div className="no-print panel stack">
          {/* Filters */}
          <div className="hm-filters toolbar">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหาเลขเคส / ห้อง / อาคาร / รายละเอียด / ทีมช่าง..."
              className="lg:col-span-2 px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <select
              value={buildingFilter}
              onChange={(e) => setBuildingFilter(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="all">ทุกอาคาร / พื้นที่</option>
              <option value="A">อาคาร A</option>
              <option value="B">อาคาร B</option>
              <option value="ส่วนกลาง">ส่วนกลาง</option>
              <option value="ไม่ระบุ">ไม่ระบุพื้นที่</option>
            </select>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="all">ทุกประเภทงาน</option>
              {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
            <select
              value={responsibilityFilter}
              onChange={(e) => setResponsibilityFilter(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="all">ทุกผู้รับผิดชอบ</option>
              {Object.entries(RESPONSIBILITY_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>

          <div className="hm-actions"><label htmlFor="hm-status-filter">สถานะ:</label><select id="hm-status-filter" value={quickFilter} onChange={(e) => setQuickFilter(e.target.value as QuickFilter)}><option value="all">ทั้งหมด</option><option value="open">งานค้าง</option><option value="no_response">ยังไม่ตอบรับ</option><option value="urgent">เร่งด่วน</option><option value="scheduled">มีนัดหมาย</option><option value="repair_reported">ซ่อมแล้วรอตรวจ</option><option value="closed">ปิดงานแล้ว</option></select></div>
          {/* Table */}
          <p className="hm-table-hint">เลื่อนตารางซ้าย–ขวาเพื่อดูข้อมูลครบทุกคอลัมน์</p>
          <div className="hm-table table-wrap">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 uppercase">
                <tr>
                  <th className="px-3 py-3">เลขเคส / วันแจ้ง</th>
                  <th className="px-3 py-3">อาคาร / ห้อง</th>
                  <th className="px-3 py-3">ประเภทงาน &amp; รายละเอียดปัญหา</th>
                  <th className="px-3 py-3">การตอบรับ / เวลารอ</th>
                  <th className="px-3 py-3">สถานะการซ่อม / นัดหมาย</th>
                  <th className="px-3 py-3">ผู้รับผิดชอบ &amp; ทีมช่าง</th>
                  <th className="px-3 py-3 text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredTickets.map((t) => (
                  <tr key={t.ticket_id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-3 whitespace-nowrap">
                      <div className="font-bold text-slate-900">{t.case_key}</div>
                      <div className="text-xs text-slate-500">{formatBangkokDateTime(t.reported_at)}</div>
                      <span className="hm-urgency" data-urgency={t.urgency}>
                        {URGENCY_LABELS[t.urgency]}
                      </span>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <div className="font-semibold text-slate-900">{t.location || 'ไม่ระบุห้อง'}</div>
                      <div className="text-xs text-slate-500">{t.building ? `อาคาร ${t.building}` : '—'}</div>
                    </td>
                    <td className="px-3 py-3 max-w-md">
                      <div className="text-[11px] font-medium text-blue-700">{CATEGORY_LABELS[t.category] || t.category}</div>
                      <div className="font-medium text-slate-900">{t.title}</div>
                      {t.details && t.details !== t.title && (
                        <div className="text-xs text-slate-600 line-clamp-2 mt-0.5">{t.details}</div>
                      )}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span className={`badge ${t.response_status === 'no_response_observed' ? 'bad' : t.response_status === 'unknown' ? 'warn' : 'good'}`}>
                        {RESPONSE_STATUS_LABELS[t.response_status]}
                      </span>
                      <div className="text-[11px] text-slate-500 mt-1">
                        รอตอบรับ: {t.first_response_at ? formatDurationBetween(t.reported_at, t.first_response_at) : formatDurationBetween(t.reported_at)}
                      </div>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span className={`badge ${t.repair_status === 'closed' ? 'good' : t.repair_status === 'repair_reported' ? 'info' : t.repair_status === 'reported' ? 'bad' : 'warn'}`}>
                        {REPAIR_STATUS_LABELS[t.repair_status]}
                      </span>
                      <div className="text-[11px] text-slate-500 mt-1">
                        อายุงาน: {formatDurationBetween(t.reported_at, t.closed_at)}
                      </div>
                      {t.repair_reported_at && <div className="muted small">แจ้งซ่อมเสร็จ: {formatBangkokDateTime(t.repair_reported_at)}</div>}
                      {t.scheduled_at && (
                        <div className="text-[11px] text-indigo-700 font-medium mt-0.5">
                          นัด: {formatBangkokDateTime(t.scheduled_at)}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <div className="text-xs font-semibold text-slate-800">{RESPONSIBILITY_LABELS[t.responsibility]}</div>
                      {t.assigned_team ? (
                        <div className="text-xs text-slate-600 mt-0.5">
                          ทีม: {t.assigned_team} {t.assigned_headcount ? `(${t.assigned_headcount} คน)` : ''}
                        </div>
                      ) : (
                        <div className="text-xs text-slate-400 mt-0.5">ยังไม่มอบหมายทีม</div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => openTicketModal(t)}
                        className="button"
                      >
                        รายละเอียด
                      </button>
                    </td>
                  </tr>
                ))}
                {filteredTickets.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      ไม่พบรายการที่ตรงกับเงื่อนไขการค้นหา
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: AI REVIEW QUEUE */}
      {tab === 'review_queue' && (
        <div className="no-print stack">
          {canManage && <div className="hm-actions"><button type="button" className="button" onClick={() => setShowReconcile(true)}>นำเข้าแชท LINE ย้อนหลัง</button></div>}
          <div className="bg-purple-50 border border-purple-200 rounded-xl p-3 text-xs text-purple-900">
            <strong>นโยบายความปลอดภัย AI:</strong> AI ทำหน้าที่วิเคราะห์และเสนอรายการเท่านั้น ห้ามปิดงานอัตโนมัติ ห้ามกำหนดผู้รับผิดชอบหรือกำลังคนโดยไม่มีผู้ควบคุมงานยืนยัน
          </div>
          <div className="hm-actions hm-review-search">
            <input aria-label="ค้นหาข้อความรอตรวจสอบ" placeholder="ค้นหาห้อง / รายละเอียด / Ticket" value={reviewSearch} onChange={e => {setReviewSearch(e.target.value);setBatchConfirm(false)}} />
            <span className="text-xs">แสดง {shownQueue.length}/{openQueueItems.length} รายการ · งานเร่งด่วน {openQueueItems.filter(q => reviewPriority(q) < 2).length}</span>
          </div>
          {canManage && <div className="panel stack hm-review-batch">
            <div className="hm-actions">
              <button className="button" type="button" disabled={reviewDisabled || !selectableQueue.length} onClick={() => {setReviewSelected(Object.fromEntries(selectableQueue.map(q => [q.message_key,true])));setBatchConfirm(false)}}>เลือกข้อเสนอที่พร้อมในผลค้นหา</button>
              <button className="button" type="button" disabled={reviewDisabled || !selectedQueue.length} onClick={() => {setReviewSelected({});setBatchConfirm(false)}}>ยกเลิกการเลือก</button>
              <button className="button" type="button" disabled={reviewDisabled || !selectedQueue.length} onClick={() => setBatchConfirm(true)}>ตรวจทานรายการที่เลือก ({selectedQueue.length})</button>
            </div>
            {batchConfirm && <div className="stack bg-amber-50 p-3 rounded-lg">
              <strong>ยืนยันการดำเนินการ {selectedQueue.length} ข้อความ</strong>
              {selectedQueue.map(q => <div key={q.message_key} className="text-xs">{reviewEdits[q.message_key]?.location || reviewFields(q).location || 'ไม่ระบุห้อง'} · {reviewEdits[q.message_key]?.title || reviewFields(q).title} · {getDecision(q) ? REVIEW_ACTION_LABELS[getDecision(q) as ReviewDecision] : 'ยังไม่ได้เลือกวิธีดำเนินการ'}{getDecision(q) === 'approve_link' ? ' · ' + (snapshot?.tickets.find(t => t.ticket_id === (linkTargetByKey[q.message_key] ?? q.matched_ticket_id))?.case_key || 'ยังไม่เลือก Ticket') : ''}</div>)}
              <div className="hm-actions"><button className="button" type="button" disabled={reviewDisabled} onClick={() => void runBatchReview()}>ยืนยันบันทึกรายการที่เลือก</button><button type="button" className="button" onClick={() => setBatchConfirm(false)}>กลับไปตรวจแก้</button></div>
            </div>}
            {batchBusy && <p role="status">กำลังบันทึกทีละรายการ...</p>}
            {reviewFeedback && <p role="status" className="text-sm">{reviewFeedback}</p>}
            <p className="text-xs text-slate-600">AI เสนอเท่านั้น ไม่อนุมัติหรือปิดงานเอง · ข้อความที่ผูก Ticket เดียวกันจะแสดงใกล้กันตามระดับความเร่งด่วน</p>
          </div>}
          {shownQueue.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-slate-500 text-sm">
              ไม่มีรายการรอตรวจสอบใน AI Review Queue ขณะนี้
            </div>
          ) : (
            <div className="space-y-3 hm-review-list">
              {shownQueue.map((q) => {
                const pf = (q.proposed_fields || {}) as Record<string, string>
                const fields = {...reviewFields(q), ...reviewEdits[q.message_key]}
                const edit = (key: string, value: string) => {
                  setReviewEdits(prev => ({...prev,[q.message_key]: {...prev[q.message_key],[key]:value}}))
                  setBatchConfirm(false)
                }
                const matched = snapshot?.tickets.find(t => t.ticket_id === q.matched_ticket_id)
                return (
                  <div key={q.message_key} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3 hm-review-card">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs hm-review-meta">
                        {canManage && <input type="checkbox" aria-label={`เลือกรายการ ${fields.title}`} checked={!!reviewSelected[q.message_key]} disabled={reviewDisabled || q.review_state !== 'proposed' || !getDecision(q)} onChange={e => {setReviewSelected(prev=>({...prev,[q.message_key]:e.target.checked}));setBatchConfirm(false)}} />}
                        {reviewPriority(q) < 2 && <strong className="text-red-700">{reviewPriority(q) === 0 ? 'เร่งด่วนมาก' : 'เร่งด่วน'}</strong>}
                        <span className="px-2 py-0.5 rounded-full bg-purple-100 text-purple-800 font-medium">{q.review_state}</span>
                        <span className="text-slate-500">{formatBangkokDateTime(q.event_at)}</span>
                        <span className="text-slate-400">({q.message_type})</span>
                        {q.ai_model && <span className="text-slate-400">• {q.ai_model}</span>}
                      </div>
                      {q.match_confidence && (
                        <span className="text-xs text-indigo-700 font-medium">
                          ความมั่นใจการจับคู่: {Math.round(q.match_confidence * 100)}%
                        </span>
                      )}
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-sm text-slate-900 whitespace-pre-wrap hm-review-message">
                      {q.message_text || `[หลักฐานประเภท ${q.message_type}]`}
                    </div>
                    {q.proposed_fields && (
                      <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-xs bg-blue-50/60 border border-blue-100 rounded-lg p-2.5 hm-review-proposal">
                        <div><span className="text-slate-500">ข้อเสนอ AI:</span> <strong>{pf.action || 'review'}</strong></div>
                        <div><span className="text-slate-500">ห้อง/พื้นที่:</span> <strong>{pf.location || '—'}</strong></div>
                        <div><span className="text-slate-500">ประเภท:</span> <strong>{CATEGORY_LABELS[pf.category] || pf.category || '—'}</strong></div>
                        <div><span className="text-slate-500">สถานะเสนอ:</span> <strong>{pf.status || '—'}</strong></div>
                        <div className="col-span-2 md:col-span-5"><span className="text-slate-500">สรุป AI:</span> {pf.summary || '—'}</div>
                      </div>
                    )}
                    {matched && <div className="text-xs text-indigo-700">AI จับคู่: {matched.case_key} · {matched.location} · {matched.title} · ข้อความรอตรวจสอบที่จับคู่งานนี้ {openQueueItems.filter(x=>x.matched_ticket_id===matched.ticket_id).length}</div>}
                    {q.message_type === 'image' && <p className="text-xs text-slate-600">ได้รับเหตุการณ์รูปภาพจาก LINE แต่ระบบยังไม่มีไฟล์ภาพสำหรับเปิดดู</p>}
                    {q.reason && <div className="text-xs text-slate-600">หมายเหตุระบบ: {q.reason}</div>}
                    {q.last_error && <div className="text-xs text-rose-700">ข้อผิดพลาดล่าสุด (ลองซ้ำ {q.retry_count}): {q.last_error}</div>}
                    {canManage && <fieldset disabled={reviewDisabled} className="stack" style={{border:0,padding:0,minWidth:0}}>
                      <label className="text-xs">วิธีดำเนินการสำหรับรายการที่เลือก
                        <select className="px-2 py-1 border rounded-md ml-2" value={getDecision(q)} onChange={e=>{setReviewDecisions(prev=>({...prev,[q.message_key]:e.target.value as ReviewDecision | ''}));setReviewSelected(prev=>({...prev,[q.message_key]:false}));setBatchConfirm(false)}}>
                          <option value="">ตรวจเอง / ยังไม่เลือก</option>
                          {Object.entries(REVIEW_ACTION_LABELS).map(([key,label])=><option key={key} value={key}>{label}</option>)}
                        </select>
                      </label>
                      <details open={getDecision(q)==='approve_new'}>
                        <summary className="cursor-pointer text-xs font-medium">ตรวจ / แก้ข้อมูลก่อนสร้าง Ticket</summary>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 text-xs hm-review-edit">
                          <label>ห้อง/พื้นที่<input className="block w-full border rounded p-1" value={fields.location} onChange={e=>edit('location',e.target.value)}/></label>
                          <label>อาคาร<input className="block w-full border rounded p-1" value={fields.building} onChange={e=>edit('building',e.target.value)}/></label>
                          <label>ประเภทงาน<select className="block w-full border rounded p-1" value={fields.category} onChange={e=>edit('category',e.target.value)}>{Object.entries(CATEGORY_LABELS).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
                          <label>ความเร่งด่วน<select className="block w-full border rounded p-1" value={fields.urgency} onChange={e=>edit('urgency',e.target.value)}>{Object.entries(URGENCY_LABELS).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
                          <label className="sm:col-span-2">หัวข้องาน<input className="block w-full border rounded p-1" value={fields.title} onChange={e=>edit('title',e.target.value)}/></label>
                          <label className="sm:col-span-2">รายละเอียด<textarea className="block w-full border rounded p-1" value={fields.details} onChange={e=>edit('details',e.target.value)}/></label>
                        </div>
                      </details>
                      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 hm-review-controls">
                      <button
                        type="button"
                        disabled={reviewBusy === q.message_key}
                        onClick={() => void decideReview(q, 'approve_new')}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
                      >
                        อนุมัติสร้าง Ticket ใหม่
                      </button>
                      <select
                        value={linkTargetByKey[q.message_key] ?? q.matched_ticket_id ?? ''}
                        onChange={(e) => {setLinkTargetByKey((p) => ({ ...p, [q.message_key]: e.target.value }));setBatchConfirm(false)}}
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white max-w-xs"
                      >
                        <option value="">-- เลือก Ticket เดิมเพื่อผูก --</option>
                        {(snapshot?.tickets || []).map((t) => (
                          <option key={t.ticket_id} value={t.ticket_id}>
                            {t.case_key} · {t.location || 'ไม่ระบุ'} · {t.title}
                          </option>
                        ))}
                      </select>
                      <select
                        value={linkTypeByKey[q.message_key] ?? REVIEW_LINK_TYPES[String(q.proposed_fields?.action || '')] ?? 'followup'}
                        onChange={(e) => {setLinkTypeByKey((p) => ({ ...p, [q.message_key]: e.target.value }));setBatchConfirm(false)}}
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="followup">ติดตามงาน (Follow-up)</option>
                        <option value="response">การตอบรับ (Response)</option>
                        <option value="appointment">วันนัดหมาย (Appointment)</option>
                        <option value="repair_report">แจ้งซ่อมแล้ว (Repair Report)</option>
                      </select>
                      <button
                        type="button"
                        disabled={reviewBusy === q.message_key}
                        onClick={() => void decideReview(q, 'approve_link')}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        ผูกกับ Ticket เดิม
                      </button>
                      <button
                        type="button"
                        disabled={reviewBusy === q.message_key}
                        onClick={() => void decideReview(q, 'reject')}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 ml-auto"
                      >
                        ไม่เกี่ยวข้อง / ปฏิเสธ
                      </button>
                    </div></fieldset>}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: AUTOMATED REPORT */}
      {tab === 'report' && (
        <div className="no-print space-y-4 hm-summary">
          {groupedByCategory.map(([cat, items]) => (
            <div key={cat} className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm hm-summary-group">
              <div className="bg-slate-800 text-white px-4 py-2.5 flex items-center justify-between hm-summary-heading">
                <span className="font-semibold text-sm">{CATEGORY_LABELS[cat] || cat}</span>
                <span className="text-xs bg-white/15 px-2 py-0.5 rounded-full">{items.length} งาน</span>
              </div>
              <div className="divide-y divide-slate-100">
                {items.map((t) => (
                  <div key={t.ticket_id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm hm-summary-item">
                    <div>
                      <span className="font-bold text-slate-900 mr-2">{t.case_key}</span>
                      <span className="font-semibold text-blue-800 mr-2">{t.location || 'ไม่ระบุห้อง'}</span>
                      <span className="text-slate-800">{t.title}</span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <span className={`px-2 py-0.5 rounded-full border ${statusBadgeStyle(t.repair_status)}`}>
                        {REPAIR_STATUS_LABELS[t.repair_status]}
                      </span>
                      <span className="text-slate-600">{RESPONSIBILITY_LABELS[t.responsibility]}</span>
                      {t.assigned_team && <span className="text-slate-700 font-medium">ทีม: {t.assigned_team}</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* PRINT-ONLY A4 LANDSCAPE REGISTER */}
      <div className="print-only">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '8px', borderBottom: '2px solid #0f172a', paddingBottom: '4px' }}>
          <div>
            <h1 style={{ fontSize: '16px', fontWeight: 700, margin: 0 }}>3 KINGS CONSTRUCTION — ทะเบียนติดตามงานแจ้งซ่อมโรงแรม (Hotel Maintenance Register)</h1>
            <div style={{ fontSize: '10px', color: '#475569' }}>แยกกลุ่มงานตามประเภทช่าง • ข้อมูลสดจากฐานข้อมูล Supabase Production</div>
          </div>
          <div style={{ fontSize: '10px', textAlign: 'right' }}>
            พิมพ์เมื่อ: {formatBangkokDateTime(new Date().toISOString())}<br />
            จำนวนทั้งหมด: {filteredTickets.length} เคส
          </div>
        </div>
        {groupedByCategory.map(([cat, items]) => (
          <div key={cat} style={{ marginBottom: '10px', breakInside: 'avoid' }}>
            <div style={{ background: '#1e293b', color: '#fff', padding: '4px 8px', fontWeight: 700, fontSize: '11px' }}>
              {CATEGORY_LABELS[cat] || cat} ({items.length} งาน)
            </div>
            <table>
              <thead>
                <tr style={{ background: '#f1f5f9' }}>
                  <th style={{ width: '7%' }}>เลขเคส</th>
                  <th style={{ width: '10%' }}>วันแจ้ง</th>
                  <th style={{ width: '10%' }}>ห้อง / พื้นที่</th>
                  <th style={{ width: '25%' }}>รายละเอียดปัญหา</th>
                  <th style={{ width: '13%' }}>สถานะ / การตอบรับ</th>
                  <th style={{ width: '13%' }}>ผู้รับผิดชอบ / ทีมช่าง</th>
                  <th style={{ width: '10%' }}>วันนัดหมาย</th>
                  <th style={{ width: '12%' }}>ผลตรวจ / ติดตาม</th>
                </tr>
              </thead>
              <tbody>
                {items.map((t) => (
                  <tr key={t.ticket_id}>
                    <td><strong>{t.case_key}</strong></td>
                    <td>{formatBangkokDateTime(t.reported_at)}</td>
                    <td><strong>{t.location || 'ไม่ระบุ'}</strong></td>
                    <td>{t.title}{t.details && t.details !== t.title ? ` — ${t.details}` : ''}</td>
                    <td>{REPAIR_STATUS_LABELS[t.repair_status]} / {RESPONSE_STATUS_LABELS[t.response_status]}</td>
                    <td>{RESPONSIBILITY_LABELS[t.responsibility]}{t.assigned_team ? ` (${t.assigned_team}${t.assigned_headcount ? ` ${t.assigned_headcount} คน` : ''})` : ''}</td>
                    <td>{formatBangkokDateTime(t.scheduled_at)}</td>
                    <td>{t.site_inspection_notes || t.handoff_reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>

      {/* TICKET DETAIL & ASSIGNMENT MODAL */}
      {selectedTicket && (
        <div className="no-print fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto hm-modal">
          <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-slate-200 p-5 space-y-4 hm-modal-panel">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3 hm-modal-header">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  {selectedTicket.case_key} · {selectedTicket.location || 'ไม่ระบุห้อง'} — {selectedTicket.title}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  แจ้งเมื่อ {formatBangkokDateTime(selectedTicket.reported_at)} • อายุงาน {formatDurationBetween(selectedTicket.reported_at, selectedTicket.closed_at)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTicket(null)}
                className="text-slate-400 hover:text-slate-700 text-lg font-bold px-2"
              >
                ✕
              </button>
            </div>

            {/* Source evidence messages */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
              <div className="text-xs font-semibold text-slate-700">หลักฐานข้อความต้นทาง ({selectedTicket.messages?.length || 0} รายการ)</div>
              {(selectedTicket.messages || []).map((m) => (
                <div key={m.message_key} className="text-xs bg-white border border-slate-200 rounded-lg p-2">
                  <div className="text-slate-400 mb-0.5">
                    {formatBangkokDateTime(m.event_at)} • {m.source_kind} • {m.link_type}
                  </div>
                  <div className="text-slate-800 whitespace-pre-wrap">{m.message_text || `[${m.message_type}]`}</div>
                </div>
              ))}
            </div>

            {/* Supervisor form */}
            <fieldset disabled={!canManage} className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm" style={{border:0,padding:0,margin:0,minWidth:0}}>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">ห้อง / พื้นที่</label>
                <input value={editForm.location || ''} onChange={(e) => setEditForm((f) => ({ ...f, location: e.target.value }))} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">อาคาร</label>
                <select value={editForm.building || ''} onChange={(e) => setEditForm((f) => ({ ...f, building: e.target.value }))} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white">
                  <option value="">ไม่ระบุ</option>
                  <option value="A">อาคาร A</option>
                  <option value="B">อาคาร B</option>
                  <option value="ส่วนกลาง">ส่วนกลาง</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">ประเภทงาน</label>
                <select value={editForm.category || 'unknown'} onChange={(e) => setEditForm((f) => ({ ...f, category: e.target.value }))} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white">
                  {Object.entries(CATEGORY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">ความเร่งด่วน</label>
                <select value={editForm.urgency || 'normal'} onChange={(e) => setEditForm((f) => ({ ...f, urgency: e.target.value }))} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white">
                  {Object.entries(URGENCY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">ผู้รับผิดชอบ (ยืนยันโดยผู้ควบคุมงาน)</label>
                <select value={editForm.responsibility || 'pending_review'} onChange={(e) => setEditForm((f) => ({ ...f, responsibility: e.target.value }))} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white">
                  {Object.entries(RESPONSIBILITY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">เหตุผลส่งต่องาน (กรณีโรงแรม / ผู้รับเหมาเดิม)</label>
                <input value={editForm.handoff_reason || ''} onChange={(e) => setEditForm((f) => ({ ...f, handoff_reason: e.target.value }))} placeholder="ระบุเหตุผลการส่งต่องาน..." className="w-full px-3 py-1.5 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">ทีมช่างที่มอบหมาย</label>
                <input value={editForm.assigned_team || ''} onChange={(e) => setEditForm((f) => ({ ...f, assigned_team: e.target.value }))} placeholder="เช่น ช่างต้อย / ทีมประปา 3 Kings" className="w-full px-3 py-1.5 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">จำนวนกำลังคน (คน)</label>
                <input type="number" min={0} max={100} value={editForm.assigned_headcount || ''} onChange={(e) => setEditForm((f) => ({ ...f, assigned_headcount: e.target.value }))} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">สถานะการตอบรับ</label>
                <select value={editForm.response_status || 'unknown'} onChange={(e) => setEditForm((f) => ({ ...f, response_status: e.target.value }))} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white">
                  {Object.entries(RESPONSE_STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">สถานะการซ่อม</label>
                <select value={editForm.repair_status || 'reported'} onChange={(e) => setEditForm((f) => ({ ...f, repair_status: e.target.value }))} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white">
                  {Object.entries(REPAIR_STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">วันนัดหมายเข้าซ่อม</label>
                <input type="datetime-local" value={editForm.scheduled_at || ''} onChange={(e) => setEditForm((f) => ({ ...f, scheduled_at: e.target.value }))} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg" />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">ผลตรวจหน้างาน / บันทึกการติดตาม</label>
                <textarea rows={2} value={editForm.site_inspection_notes || ''} onChange={(e) => setEditForm((f) => ({ ...f, site_inspection_notes: e.target.value }))} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">ลิงก์รูปหลักฐานก่อนซ่อม</label>
                <input value={editForm.before_evidence_url || ''} onChange={(e) => setEditForm((f) => ({ ...f, before_evidence_url: e.target.value }))} placeholder="https://..." className="w-full px-3 py-1.5 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">ลิงก์รูปหลักฐานหลังซ่อม</label>
                <input value={editForm.after_evidence_url || ''} onChange={(e) => setEditForm((f) => ({ ...f, after_evidence_url: e.target.value }))} placeholder="https://..." className="w-full px-3 py-1.5 border border-slate-300 rounded-lg" />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  หลักฐานยืนยันการปิดงาน (บังคับระบุก่อนเปลี่ยนเป็นปิดงาน)
                </label>
                <input value={editForm.closure_evidence || ''} onChange={(e) => setEditForm((f) => ({ ...f, closure_evidence: e.target.value }))} placeholder="ระบุชื่อผู้ตรวจรับ / วันที่ตรวจรับ / ลิงก์รูปหลังซ่อม..." className="w-full px-3 py-1.5 border border-slate-300 rounded-lg" />
              </div>
            </fieldset>

            {saveFeedback && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs">{saveFeedback}</div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 hm-modal-actions">
              <button type="button" onClick={() => setSelectedTicket(null)} className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50">
                ยกเลิก
              </button>
              <button type="button" disabled={saving || !canManage} onClick={() => void saveTicket()} className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white">
                {saving ? 'กำลังบันทึก...' : 'บันทึกการอัปเดต'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RAW LINE EXPORT RECONCILIATION MODAL */}
      {showReconcile && canManage && (
        <div className="no-print fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 hm-modal">
          <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-slate-200 p-5 space-y-3 hm-modal-panel">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2 hm-modal-header">
              <h2 className="text-base font-bold text-slate-900">นำเข้าและสอบทานประวัติแชท LINE ย้อนหลัง (Reconciliation)</h2>
              <button type="button" onClick={() => setShowReconcile(false)} className="text-slate-400 hover:text-slate-700 font-bold">✕</button>
            </div>
            <p className="text-xs text-slate-600">
              วางข้อความจากไฟล์ Export แชท LINE (.txt) หรือ JSON array เพื่อนำเข้าสู่ Review Queue แบบป้องกันซ้ำ โดยรักษา Ticket ID และประวัติเดิมทั้งหมด
            </p>
            <input
              type="text"
              value={reconcileBatch}
              onChange={(e) => setReconcileBatch(e.target.value)}
              placeholder="รหัสชุดนำเข้า (เช่น above-defect-2026-12)"
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
            />
            <textarea
              rows={8}
              value={reconcileRaw}
              onChange={(e) => setReconcileRaw(e.target.value)}
              placeholder="วางเนื้อหา Raw LINE Export ที่นี่..."
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
            />
            {reconcileResult && (
              <div className="p-2.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-900 text-xs">{reconcileResult}</div>
            )}
            <div className="flex justify-end gap-2 hm-modal-actions">
              <button type="button" onClick={() => setShowReconcile(false)} className="px-4 py-2 text-xs rounded-lg border border-slate-300">ปิด</button>
              <button type="button" disabled={reconcileBusy} onClick={() => void runReconcileImport()} className="px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800">
                {reconcileBusy ? 'กำลังนำเข้า...' : 'นำเข้าสู่ Review Queue'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

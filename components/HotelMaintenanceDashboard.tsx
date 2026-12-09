'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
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
  type ResponseStatus,
  type ResponsibilityParty,
  type UrgencyLevel
} from '@/lib/hotelMaintenance'

type QuickFilter = 'all' | 'open' | 'no_response' | 'urgent' | 'scheduled' | 'repair_reported' | 'closed'
type ActiveTab = 'register' | 'review_queue' | 'report'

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

function urgencyBadgeStyle(u: UrgencyLevel): string {
  if (u === 'urgent') return 'bg-red-600 text-white'
  if (u === 'high') return 'bg-amber-500 text-white'
  if (u === 'low') return 'bg-slate-200 text-slate-700'
  return 'bg-slate-100 text-slate-700'
}

export default function HotelMaintenanceDashboard() {
  const [snapshot, setSnapshot] = useState<HotelMaintenanceSnapshot | null>(null)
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
      setError(e instanceof Error ? e.message : 'ไม่สามารถโหลดข้อมูล Hotel Maintenance ได้')
    } finally {
      setLoading(false)
    }
  }, [getToken])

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
    if (!selectedTicket) return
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

  const decideReview = async (item: HotelMaintenanceReviewItem, decision: 'approve_new' | 'approve_link' | 'reject') => {
    setReviewBusy(item.message_key)
    try {
      const token = await getToken()
      const prop = (item.proposed_fields || {}) as Record<string, string>
      const targetTicketId = linkTargetByKey[item.message_key] || item.matched_ticket_id || ''
      const linkType = linkTypeByKey[item.message_key] || 'followup'
      if (decision === 'approve_link' && !targetTicketId) {
        alert('กรุณาเลือก Ticket เป้าหมายก่อนผูกข้อความ')
        return
      }
      const res = await fetch('/api/hotel-maintenance/review', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          message_key: item.message_key,
          decision,
          ticket_id: decision === 'approve_link' ? targetTicketId : null,
          link_type: linkType,
          new_ticket: decision === 'approve_new' ? {
            location: prop.location || null,
            building: prop.building || null,
            category: prop.category || 'unknown',
            urgency: prop.urgency || 'normal',
            title: prop.summary || (item.message_text || 'แจ้งซ่อมจาก LINE').slice(0, 120),
            details: item.message_text || prop.summary || ''
          } : null
        })
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
      await loadSnapshot()
    } catch (e) {
      alert(e instanceof Error ? e.message : 'ไม่สามารถดำเนินการได้')
    } finally {
      setReviewBusy(null)
    }
  }

  const runReconcileImport = async () => {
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

  const responsibilitySummary = useMemo(() => {
    const counts: Record<ResponsibilityParty, number> = {
      three_kings: 0,
      original_contractor: 0,
      hotel: 0,
      vendor_warranty: 0,
      pending_review: 0
    }
    for (const t of snapshot?.tickets || []) {
      if (t.repair_status !== 'closed') {
        counts[t.responsibility] = (counts[t.responsibility] || 0) + 1
      }
    }
    return counts
  }, [snapshot])

  const openQueueItems = useMemo(
    () => (snapshot?.review_queue || []).filter((q) => ['pending', 'proposed', 'error'].includes(q.review_state)),
    [snapshot]
  )

  return (
    <div className="p-4 md:p-6 max-w-[1600px] mx-auto space-y-5">
      <style>{`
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

      {/* Header */}
      <div className="no-print flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-xl font-bold text-slate-900">Hotel Maintenance — ทะเบียนติดตามงานแจ้งซ่อมโรงแรม</h1>
            <span className="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
              แยกอิสระจาก Defect Flow &amp; Work Order
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3 mt-1.5 text-xs text-slate-600">
            <span>
              LINE Auto-Capture:{' '}
              <strong className={snapshot?.source_status.line_enabled ? 'text-emerald-700' : 'text-amber-700'}>
                {snapshot?.source_status.line_enabled ? 'ACTIVE (Above Defect Allowlist)' : 'PAUSED'}
              </strong>
            </span>
            <span>•</span>
            <span>LINE Auto-Reply: <strong className="text-slate-800">OFF (รับข้อมูลอย่างเดียว)</strong></span>
            <span>•</span>
            <span>อัปเดตล่าสุด: {formatBangkokDateTime(snapshot?.generated_at)}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowReconcile(true)}
            className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
          >
            นำเข้าแชท LINE ย้อนหลัง (Reconcile)
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="px-3 py-2 text-xs font-medium rounded-lg bg-slate-900 hover:bg-slate-800 text-white"
          >
            พิมพ์ / Export PDF (A4 แนวนอน)
          </button>
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            disabled={loading}
            className="px-3 py-2 text-xs font-medium rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-800"
          >
            {loading ? 'กำลังโหลด...' : 'รีเฟรช'}
          </button>
        </div>
      </div>

      {error && (
        <div className="no-print p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm">
          เกิดข้อผิดพลาด: {error}
        </div>
      )}

      {/* KPI Cards */}
      {snapshot && (
        <div className="no-print grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
          {[
            { key: 'all', label: 'งานทั้งหมด', value: snapshot.counts.tickets, cls: 'border-slate-200 bg-white' },
            { key: 'open', label: 'งานค้างทั้งหมด', value: snapshot.counts.tickets - snapshot.counts.closed_tickets, cls: 'border-amber-200 bg-amber-50/50' },
            { key: 'no_response', label: 'ยังไม่ตอบรับ', value: snapshot.counts.no_response, cls: 'border-rose-200 bg-rose-50/60' },
            { key: 'urgent', label: 'เร่งด่วน', value: snapshot.counts.urgent_or_high, cls: 'border-red-200 bg-red-50/60' },
            { key: 'scheduled', label: 'มีวันนัดหมาย', value: snapshot.counts.scheduled, cls: 'border-indigo-200 bg-indigo-50/50' },
            { key: 'repair_reported', label: 'แจ้งซ่อมแล้ว รอตรวจ', value: snapshot.counts.repair_reported, cls: 'border-sky-200 bg-sky-50/60' },
            { key: 'closed', label: 'ปิดงานแล้ว', value: snapshot.counts.closed_tickets, cls: 'border-emerald-200 bg-emerald-50/50' },
            { key: 'queue', label: 'AI Review Queue', value: snapshot.counts.review_queue_open, cls: 'border-purple-200 bg-purple-50/60' }
          ].map((card) => (
            <button
              key={card.key}
              type="button"
              onClick={() => {
                if (card.key === 'queue') {
                  setTab('review_queue')
                } else {
                  setTab('register')
                  setQuickFilter(card.key as QuickFilter)
                }
              }}
              className={`text-left p-3 rounded-xl border transition shadow-sm hover:shadow ${card.cls} ${
                (card.key !== 'queue' && tab === 'register' && quickFilter === card.key) || (card.key === 'queue' && tab === 'review_queue')
                  ? 'ring-2 ring-blue-500'
                  : ''
              }`}
            >
              <div className="text-[11px] text-slate-600 truncate">{card.label}</div>
              <div className="text-2xl font-bold text-slate-900 mt-0.5">{card.value}</div>
            </button>
          ))}
        </div>
      )}

      {/* Responsibility Breakdown Strip */}
      {snapshot && (
        <div className="no-print bg-white border border-slate-200 rounded-xl p-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-slate-700 mr-1">แยกผู้รับผิดชอบ (งานค้าง):</span>
          {(Object.keys(RESPONSIBILITY_LABELS) as ResponsibilityParty[]).map((party) => (
            <button
              key={party}
              type="button"
              onClick={() => {
                setTab('register')
                setResponsibilityFilter(responsibilityFilter === party ? 'all' : party)
              }}
              className={`px-2.5 py-1 rounded-full border transition ${
                responsibilityFilter === party
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {RESPONSIBILITY_LABELS[party]}: <strong>{responsibilitySummary[party]}</strong>
            </button>
          ))}
        </div>
      )}

      {/* Tabs */}
      <div className="no-print flex items-center gap-2 border-b border-slate-200">
        {[
          { id: 'register', label: `ทะเบียนงานแจ้งซ่อม (${filteredTickets.length})` },
          { id: 'review_queue', label: `AI Review Queue (${openQueueItems.length})` },
          { id: 'report', label: 'รายงานสรุปอัตโนมัติ (แยกประเภทช่าง)' }
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as ActiveTab)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition ${
              tab === t.id
                ? 'border-blue-600 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: REGISTER */}
      {tab === 'register' && (
        <div className="no-print space-y-3">
          {/* Filters */}
          <div className="bg-white border border-slate-200 rounded-xl p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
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

          {/* Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto shadow-sm">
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
                      <span className={`inline-block mt-1 text-[10px] px-1.5 py-0.5 rounded font-medium ${urgencyBadgeStyle(t.urgency)}`}>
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
                      <div className="text-[11px] text-slate-400 mt-1">
                        หลักฐานข้อความ: {t.messages?.length || 0} รายการ {t.followup_count > 0 ? `• ติดตาม ${t.followup_count} ครั้ง` : ''}
                      </div>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span className={`inline-block text-xs px-2 py-0.5 rounded-full border ${responseBadgeStyle(t.response_status)}`}>
                        {RESPONSE_STATUS_LABELS[t.response_status]}
                      </span>
                      <div className="text-[11px] text-slate-500 mt-1">
                        รอตอบรับ: {t.first_response_at ? formatDurationBetween(t.reported_at, t.first_response_at) : formatDurationBetween(t.reported_at)}
                      </div>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span className={`inline-block text-xs px-2 py-0.5 rounded-full border ${statusBadgeStyle(t.repair_status)}`}>
                        {REPAIR_STATUS_LABELS[t.repair_status]}
                      </span>
                      <div className="text-[11px] text-slate-500 mt-1">
                        อายุงาน: {formatDurationBetween(t.reported_at, t.closed_at)}
                      </div>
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
                      {t.handoff_reason && (
                        <div className="text-[11px] text-amber-700 mt-0.5 line-clamp-1">เหตุผลส่งต่อ: {t.handoff_reason}</div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => openTicketModal(t)}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800"
                      >
                        ตรวจ / มอบหมาย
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
        <div className="no-print space-y-3">
          <div className="bg-purple-50 border border-purple-200 rounded-xl p-3 text-xs text-purple-900">
            <strong>นโยบายความปลอดภัย AI:</strong> AI ทำหน้าที่วิเคราะห์และเสนอรายการเท่านั้น ห้ามปิดงานอัตโนมัติ ห้ามกำหนดผู้รับผิดชอบหรือกำลังคนโดยไม่มีผู้ควบคุมงานยืนยัน
          </div>
          {openQueueItems.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-slate-500 text-sm">
              ไม่มีรายการรอตรวจสอบใน AI Review Queue ขณะนี้
            </div>
          ) : (
            <div className="space-y-3">
              {openQueueItems.map((q) => {
                const pf = (q.proposed_fields || {}) as Record<string, string>
                return (
                  <div key={q.message_key} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs">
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
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-sm text-slate-900 whitespace-pre-wrap">
                      {q.message_text || `[หลักฐานประเภท ${q.message_type}]`}
                    </div>
                    {q.proposed_fields && (
                      <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-xs bg-blue-50/60 border border-blue-100 rounded-lg p-2.5">
                        <div><span className="text-slate-500">ข้อเสนอ AI:</span> <strong>{pf.action || 'review'}</strong></div>
                        <div><span className="text-slate-500">ห้อง/พื้นที่:</span> <strong>{pf.location || '—'}</strong></div>
                        <div><span className="text-slate-500">ประเภท:</span> <strong>{CATEGORY_LABELS[pf.category] || pf.category || '—'}</strong></div>
                        <div><span className="text-slate-500">สถานะเสนอ:</span> <strong>{pf.status || '—'}</strong></div>
                        <div className="col-span-2 md:col-span-5"><span className="text-slate-500">สรุป AI:</span> {pf.summary || '—'}</div>
                      </div>
                    )}
                    {q.reason && <div className="text-xs text-slate-600">หมายเหตุระบบ: {q.reason}</div>}
                    {q.last_error && <div className="text-xs text-rose-700">ข้อผิดพลาดล่าสุด (ลองซ้ำ {q.retry_count}): {q.last_error}</div>}
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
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
                        onChange={(e) => setLinkTargetByKey((p) => ({ ...p, [q.message_key]: e.target.value }))}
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
                        value={linkTypeByKey[q.message_key] ?? 'followup'}
                        onChange={(e) => setLinkTypeByKey((p) => ({ ...p, [q.message_key]: e.target.value }))}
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
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: AUTOMATED REPORT */}
      {tab === 'report' && (
        <div className="no-print space-y-4">
          {groupedByCategory.map(([cat, items]) => (
            <div key={cat} className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
              <div className="bg-slate-800 text-white px-4 py-2.5 flex items-center justify-between">
                <span className="font-semibold text-sm">{CATEGORY_LABELS[cat] || cat}</span>
                <span className="text-xs bg-white/15 px-2 py-0.5 rounded-full">{items.length} งาน</span>
              </div>
              <div className="divide-y divide-slate-100">
                {items.map((t) => (
                  <div key={t.ticket_id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm">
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
        <div className="no-print fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-slate-200 p-5 space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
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
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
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
            </div>

            {saveFeedback && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs">{saveFeedback}</div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button type="button" onClick={() => setSelectedTicket(null)} className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white hover:bg-slate-50">
                ยกเลิก
              </button>
              <button type="button" disabled={saving} onClick={() => void saveTicket()} className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white">
                {saving ? 'กำลังบันทึก...' : 'บันทึกการอัปเดต'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RAW LINE EXPORT RECONCILIATION MODAL */}
      {showReconcile && (
        <div className="no-print fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-slate-200 p-5 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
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
            <div className="flex justify-end gap-2">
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

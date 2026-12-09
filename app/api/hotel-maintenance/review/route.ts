import { NextRequest } from 'next/server'
import { authorizeHotelMaintenance, hmJson, mapHotelMaintenanceError } from '@/lib/hotelMaintenanceServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const gate = await authorizeHotelMaintenance(request, 'manage')
  if (gate.error) return gate.error
  try {
    const body = await request.json()
    const messageKey = typeof body?.message_key === 'string' ? body.message_key.trim() : ''
    const decision = typeof body?.decision === 'string' ? body.decision.trim() : ''
    if (!messageKey || !['approve_new', 'approve_link', 'reject'].includes(decision)) {
      return hmJson({ error: 'invalid_review_decision' }, 400)
    }
    const { data, error } = await gate.client!.rpc('hotel_maintenance_review_decide', {
      p_message_key: messageKey,
      p_decision: decision,
      p_ticket_id: body?.ticket_id || null,
      p_new_ticket: body?.new_ticket || null,
      p_link_type: body?.link_type || 'followup',
      p_note: body?.note || null
    })
    if (error) throw error
    return hmJson({ ok: true, result: data })
  } catch (error) {
    const mapped = mapHotelMaintenanceError(error)
    return hmJson({ error: mapped.error }, mapped.status)
  }
}

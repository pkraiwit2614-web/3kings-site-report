import { NextRequest } from 'next/server'
import { authorizeHotelMaintenance, hmJson, mapHotelMaintenanceError } from '@/lib/hotelMaintenanceServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const gate = await authorizeHotelMaintenance(request, 'manage')
  if (gate.error) return gate.error
  try {
    const body = await request.json()
    const batchId = typeof body?.batch_id === 'string' ? body.batch_id.trim() : ''
    const messages = Array.isArray(body?.messages) ? body.messages : null
    if (!messages || messages.length === 0 || messages.length > 500) {
      return hmJson({ error: 'invalid_messages_count' }, 400)
    }
    const { data, error } = await gate.client!.rpc('hotel_maintenance_reconcile_import', {
      p_batch_id: batchId || 'raw-line-export',
      p_messages: messages
    })
    if (error) throw error
    return hmJson({ ok: true, ...(data as Record<string, unknown>) })
  } catch (error) {
    const mapped = mapHotelMaintenanceError(error)
    return hmJson({ error: mapped.error }, mapped.status)
  }
}

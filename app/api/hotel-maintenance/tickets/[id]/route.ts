import { NextRequest } from 'next/server'
import { authorizeHotelMaintenance, hmJson, mapHotelMaintenanceError } from '@/lib/hotelMaintenanceServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const gate = await authorizeHotelMaintenance(request, 'manage')
  if (gate.error) return gate.error
  const { id } = await context.params
  if (!UUID_RE.test(id || '')) {
    return hmJson({ error: 'invalid_ticket_id' }, 400)
  }
  try {
    const patch = await request.json()
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return hmJson({ error: 'invalid_payload' }, 400)
    }
    const { data, error } = await gate.client!.rpc('hotel_maintenance_ticket_update', {
      p_ticket_id: id,
      p_patch: patch
    })
    if (error) throw error
    return hmJson({ ok: true, ticket: data })
  } catch (error) {
    const mapped = mapHotelMaintenanceError(error)
    return hmJson({ error: mapped.error }, mapped.status)
  }
}

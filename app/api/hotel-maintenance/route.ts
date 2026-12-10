import { NextRequest } from 'next/server'
import { authorizeHotelMaintenance, hmJson, mapHotelMaintenanceError } from '@/lib/hotelMaintenanceServer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const gate = await authorizeHotelMaintenance(request, 'view')
  if (gate.error) return gate.error
  try {
    const { data, error } = await gate.client!.rpc('hotel_maintenance_dashboard_read')
    if (error) throw error
    return hmJson({ ok: true, ...(data as Record<string, unknown>), canManage: gate.canManage === true })
  } catch (error) {
    const mapped = mapHotelMaintenanceError(error)
    return hmJson({ error: mapped.error }, mapped.status)
  }
}

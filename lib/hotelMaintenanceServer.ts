import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { readPermissionSnapshot } from '@/lib/permissionServer'
import { canAccessHotelMaintenance, canManageHotelMaintenance, resolveAccessRole } from '@/lib/accessControl'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://wtqubwdduzedmcvyhbgs.supabase.co'
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_Ruyka15H3QApZKY9q2U-Vg_CjmEuMRX'

export function hmJson(value: unknown, status = 200) {
  return NextResponse.json(value, {
    status,
    headers: {
      'cache-control': 'private, no-store, max-age=0',
      'x-content-type-options': 'nosniff'
    }
  })
}

export async function authorizeHotelMaintenance(request: NextRequest, mode: 'view' | 'manage') {
  const authorization = request.headers.get('authorization') || ''
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || ''
  if (!token || !SUPABASE_KEY) {
    return { error: hmJson({ error: 'unauthorized' }, 401) }
  }
  const client = createClient(SUPABASE_URL, SUPABASE_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false }
  })
  const { data: { user }, error } = await client.auth.getUser(token)
  if (error || !user) {
    return { error: hmJson({ error: 'unauthorized' }, 401) }
  }
  const { data: profile, error: profileError } = await client
    .from('profiles')
    .select('role,active')
    .eq('user_id', user.id)
    .maybeSingle()
  if (profileError || !profile?.active) {
    return { error: hmJson({ error: 'forbidden' }, 403) }
  }
  const role = resolveAccessRole(profile.role, user.id)
  if (!role) {
    return { error: hmJson({ error: 'forbidden' }, 403) }
  }
  let snapshot
  try { snapshot = await readPermissionSnapshot(client) }
  catch { return { error: hmJson({ error: 'permission_check_unavailable' }, 503) } }
  const canManage = canManageHotelMaintenance(role, snapshot)
  const allowed = mode === 'manage' ? canManage : canAccessHotelMaintenance(role, snapshot)
  if (!allowed) {
    return { error: hmJson({ error: 'forbidden' }, 403) }
  }
  return { client, role, userId: user.id, canManage }
}

export function mapHotelMaintenanceError(error: unknown) {
  const msg = error instanceof Error ? error.message : String(error || 'hotel_maintenance_error')
  if (msg.includes('HOTEL_MAINTENANCE_UNAUTHORIZED')) return { error: 'unauthorized', status: 401 }
  if (msg.includes('HOTEL_MAINTENANCE_FORBIDDEN')) return { error: 'forbidden', status: 403 }
  if (msg.includes('closure_evidence_required')) return { error: 'closure_evidence_required', status: 400 }
  if (msg.includes('ticket_not_found') || msg.includes('message_not_found')) return { error: msg, status: 404 }
  if (msg.includes('invalid_') || msg.includes('ticket_id_required')) return { error: msg, status: 400 }
  return { error: 'hotel_maintenance_request_failed', status: 503 }
}

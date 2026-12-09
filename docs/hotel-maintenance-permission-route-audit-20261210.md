# PR #298 — Active Route Coverage audit (2026-12-10 ICT)

Source: exact parent 36b45d4aa3be415ff0035cac4500d0ec4c83afd2, app page/layout tree, accessControl, root AccessBoundary, RolePermissionMatrix, real production pg_policies and matrix read-only. Previous CI run 48365975979 passed and published Hotel Maintenance E2E artifact 16314388420. New SHA requires new CI.

| Class | Routes | Control |
|---|---|---|
| Dashboard | /, /wallpaper | dashboard (shared) |
| Presentation | /presentation, /presentation/condo-defect, /site-photos | presentation (shared) |
| Schedule | /schedule | schedule |
| Reports | /reports, /weekly, /projects/[id], /reports/new, /reports/[id]/edit, /reports/quick | reports (new/edit/quick are redirects) |
| Defect | /defect-flow, /defects, /defects/common, /work-order, /contractor-quality | defect; Work Order/Contractor Quality internal and read-only |
| Hotel Maintenance | /hotel-maintenance | hotel_maintenance independent |
| Materials, Procurement, Contact Book, Payroll | /materials, /procurement, /contact-book, /reports/labour | separate existing modules |
| System | /users (+ Activity Log tab) | users/activity, protected Owner |
| Reconciliation | /data-health, /photo-mapping, /data-health/agent-security-qa | reconciliation, protected Owner |
| Auth/system | /login, /account, /reset-password, /no-access | existing auth/self-service/denial rules; not editable business permissions |
| Diagnostic | /agent-access-qa | active authenticated diagnostic page, actual API rejects non-owner and anonymous; not an editable business permission |
| Preview-only | /data-health/agent-sop-preview | preview-only and Owner gates |
| Retired | /calendar, /hotel-room-status, /hotel-work-plan | server notFound; preserve legacy module rows and existing system behavior |

Production RLS evidence: daily_reports uses reports; projects uses dashboard/presentation union; drive_photo_index and report_photos use presentation/reports union; site_operations_entries uses reports/payroll union; condo_room_status uses defect/hotel/workplan union. defect_work_order_snapshot and contractor_quality_history use internal profile allowlist plus defect override. Thus aliases share existing data entitlements; no claim of individual independent settings. No RLS policies or other business module behavior are modified. Separate data entitlements would require additional scoped redesign and tests, not a UI-only toggle.

Found issue: default landing could choose retired hotel or calendar routes when only Hotel Maintenance was permitted. Fix excludes retired routes from landing candidates, retains historical permission rows, includes active Contact Book as fallback. Explicitly label shared module and protected routes in Matrix. Add all-page inventory regression plus real authenticated Hotel Maintenance-only landing test. No production writes in this change. Release only after exact SHA CI/E2E and required build pass; preserve old roles and business data.

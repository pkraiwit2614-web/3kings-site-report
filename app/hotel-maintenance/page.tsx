'use client'

import AppShell from '@/components/AppShell'
import HotelMaintenanceDashboard from '@/components/HotelMaintenanceDashboard'

export default function HotelMaintenancePage() {
  return (
    <AppShell>
      {/* Keep print-specific fixes on this route; other report modules are unchanged. */}
      <style>{`
        @media print {
          body:has(.hm-page) .mobile-nav,
          body:has(.hm-page) .mobile-more-sheet,
          body:has(.hm-page) .mobile-more-backdrop,
          body:has(.hm-page) .sidebar,
          body:has(.hm-page) .defect-section-tabs,
          body:has(.hm-page) .role-preview-banner { display: none !important; }
          .app-shell:has(.hm-page), .main:has(.hm-page) {
            display: block !important; min-height: 0 !important;
            height: auto !important; margin: 0 !important; padding: 0 !important;
            overflow: visible !important;
          }
          .hm-page { display: block !important; }
          .hm-page > .print-only { display: block !important; }
          .hm-page > .print-only > div:not(:first-child) {
            break-inside: auto !important; page-break-inside: auto !important;
          }
          .hm-page > .print-only > div:not(:first-child) > div:first-child {
            break-after: avoid-page; page-break-after: avoid;
          }
          .hm-page .print-only table { break-inside: auto; page-break-inside: auto; }
          .hm-page .print-only thead { display: table-header-group; }
          .hm-page .print-only tr { break-inside: avoid; page-break-inside: avoid; }
        }
      `}</style>
      <HotelMaintenanceDashboard />
    </AppShell>
  )
}

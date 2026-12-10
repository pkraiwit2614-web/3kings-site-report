import assert from 'node:assert/strict'
import fs from 'node:fs'
import { chromium } from 'playwright'

const route = fs.readFileSync('app/hotel-maintenance/page.tsx', 'utf8')
const dashboard = fs.readFileSync('components/HotelMaintenanceDashboard.tsx', 'utf8')
const css = route.split('<style>{' + String.fromCharCode(96))[1]?.split(String.fromCharCode(96) + '}</style>')[0]
const dashboardCss = dashboard.split('<style>{' + String.fromCharCode(96))[1]?.split(String.fromCharCode(96) + '}</style>')[0]
assert.ok(css?.includes('@media print'), 'missing route-scoped print CSS')
assert.ok(dashboardCss?.includes('@page { size: A4 landscape'), 'missing A4 landscape rule')
const global = fs.readFileSync('app/globals.css','utf8')
const rows = Array.from({length:29},(_,i)=>'<tr><td>QA-'+(i+1)+'</td><td>Synthetic maintenance evidence only</td><td>Scheduled</td></tr>').join('')
const markup = '<div class="app-shell"><aside class="sidebar">Sidebar QA</aside><main class="main"><div class="defect-section-tabs">Tabs QA</div><div class="hm-page stack-lg"><div class="no-print">Screen QA</div><div class="print-only"><div>Print register QA</div><div id="trade" style="break-inside:avoid"><div>Trade QA</div><table><thead><tr><th>ID</th><th>Description</th><th>Status</th></tr></thead><tbody>'+rows+'</tbody></table></div></div></div></main><nav class="mobile-nav">Mobile menu QA</nav><div class="mobile-more-sheet">More menu QA</div><div class="mobile-more-backdrop">Backdrop QA</div></div>'
const browser = await chromium.launch({headless:true})
try {
  const page = await browser.newPage({viewport:{width:640,height:900}})
  await page.setContent('<!doctype html><html><head><style>'+global+'\n'+dashboardCss+'\n'+css+'</style></head><body>'+markup+'</body></html>')
  await page.emulateMedia({media:'screen'})
  assert.notEqual(await page.locator('.mobile-nav').evaluate(e=>getComputedStyle(e).display),'none')
  assert.equal(await page.locator('.print-only').evaluate(e=>getComputedStyle(e).display),'none')
  await page.emulateMedia({media:'print'})
  for(const selector of ['.mobile-nav','.sidebar','.mobile-more-sheet','.mobile-more-backdrop','.defect-section-tabs','.no-print']){
    assert.equal(await page.locator(selector).evaluate(e=>getComputedStyle(e).display),'none',selector+' leaked into print')
  }
  assert.equal(await page.locator('#trade').evaluate(e=>getComputedStyle(e).breakInside),'auto')
  assert.equal(await page.locator('thead').evaluate(e=>getComputedStyle(e).display),'table-header-group')
  assert.equal(await page.locator('tbody tr').first().evaluate(e=>getComputedStyle(e).breakInside),'avoid')
  assert.equal(await page.locator('tbody tr').count(),29)
  assert.equal(await page.locator('.hm-page').evaluate(e=>getComputedStyle(e).display),'block')
  assert.equal(await page.locator('.print-only').evaluate(e=>getComputedStyle(e).display),'block')
  fs.mkdirSync('qa-hotel-maintenance-print',{recursive:true})
  await page.pdf({path:'qa-hotel-maintenance-print/synthetic-register.pdf',preferCSSPageSize:true,printBackground:true})
  await page.screenshot({path:'qa-hotel-maintenance-print/print-media.png',fullPage:true})
  console.log('Synthetic Chromium print checks passed (not production visual QA).')
} finally { await browser.close() }

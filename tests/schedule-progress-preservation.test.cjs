const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');
const { createHash } = require('node:crypto');

// Load route.ts
const route = fs.readFileSync(path.join(__dirname, '../app/api/sync/drive/route.ts'), 'utf8');
const state = { sheets: {}, rpcCalls: [] };
const compiled = stripTypeScriptTypes(route.replace(/^import .*$/gm, '').replace(/^export /gm, ''));
const api = new Function('NextResponse', 'createClient', 'readSheet', 'createHash',
  compiled + '\nreturn {POST, pct, normalizeHeader, parseSchedule}'
)(
  { json: (data, init) => ({ data, status: init?.status || 200 }) },
  () => ({
    rpc: async (name, args) => {
      state.rpcCalls.push({ name, args });
      return { data: { ok: true }, error: null };
    }
  }),
  async (_buffer, sheet) => {
    if (!state.sheets[sheet]) throw new Error('Missing synthetic sheet: ' + sheet);
    return state.sheets[sheet];
  },
  createHash
);

function request(query) {
  return {
    url: 'https://example.test/api/sync/drive?' + query,
    headers: { get: () => 'synthetic-sync-key' },
    arrayBuffer: async () => new Uint8Array([1]).buffer
  };
}

async function runTests() {
  console.log('Testing Schedule page stays read-only while forward sync remains available...');
  const scheduleUi = fs.readFileSync(path.join(__dirname, '../components/SchedulePlanActualV41.tsx'), 'utf8');
  assert.doesNotMatch(scheduleUi, /ScheduleEditPanel|schedule_save_web_override/, 'Retired web editor must not be mounted or callable from Schedule UI');
  assert.ok(scheduleUi.includes("s.from('v_schedule_tasks')"), 'Schedule UI must keep its read-only data source');
  assert.match(route, /drive_sync_apply_schedule/, 'Existing Excel to Schedule RPC must remain available');
  const retirementSql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261107234000_retire_schedule_web_editor.sql'), 'utf8');
  assert.ok(retirementSql.includes('DROP FUNCTION IF EXISTS public.schedule_save_web_override'), 'Only obsolete web writer is decommissioned');
  assert.doesNotMatch(retirementSql, /DROP (?:TABLE|VIEW)/i, 'Existing read-model and historical data must not be deleted');
  assert.doesNotMatch(retirementSql, /DROP FUNCTION.*drive_sync_apply_schedule/i, 'Forward Schedule import must not be dropped');
  console.log('Testing pct() edge cases...');
  assert.equal(api.pct(null), null);
  assert.equal(api.pct(''), null);
  assert.equal(api.pct('-'), null);
  assert.equal(api.pct(0), 0);
  assert.equal(api.pct('0%'), 0);
  assert.equal(api.pct(0.01), 0.01);
  assert.equal(api.pct('1%'), 0.01);
  assert.equal(api.pct(0.75), 0.75);
  assert.equal(api.pct('75%'), 0.75);
  assert.equal(api.pct(75), 0.75);
  assert.equal(api.pct(1), 1);
  assert.equal(api.pct('100%'), 1);
  assert.equal(api.pct('abc'), null);

  console.log('Testing schedule parse with Blank/NULL preservation...');
  const scheduleHeaders = [
    'ID', 'หมวดหลัก', 'Task Name ตาม Schedule', 'พื้นที่/ชั้น',
    '% หน้างานล่าสุด', 'สถานะหน้างาน', 'ปัญหา/อุปสรรค',
    'งานถัดไป/แนวทางแก้', 'วันที่อัปเดต'
  ];

  state.sheets = {
    'ติดตามความคืบหน้าP6': [
      scheduleHeaders,
      ['1', 'Structure', 'Task 1 - Genuine Zero', 'F1', 0, 'Not started', '', '', '01/11/2026'],
      ['2', 'Structure', 'Task 2 - Blank Progress', 'F1', null, 'In progress', '', '', '01/11/2026'],
      ['3', 'Structure', 'Task 3 - Empty String', 'F1', '', 'In progress', '', '', '01/11/2026'],
      ['4', 'Structure', 'Task 4 - 75 Percent', 'F1', 0.75, 'In progress', '', '', '01/11/2026'],
      ['5', 'Structure', 'Task 5 - 1 Percent String', 'F1', '1%', 'In progress', '', '', '01/11/2026']
    ]
  };

  const res = await api.POST(request('kind=schedule&project=AV-P6'));
  assert.equal(res.status, 200);
  const rpc = state.rpcCalls.find(c => c.name === 'drive_sync_apply_schedule');
  assert.ok(rpc, 'drive_sync_apply_schedule was called');
  
  const rows = rpc.args.p_rows;
  assert.equal(rows.length, 5);
  
  // Verify Task 1: Genuine zero is 0
  assert.equal(rows[0].actual_progress, 0, 'Genuine zero should be 0');
  
  // Verify Task 2: Blank cell is null (NOT 0!)
  assert.equal(rows[1].actual_progress, null, 'Blank cell should be null, not 0');
  
  // Verify Task 3: Empty string is null (NOT 0!)
  assert.equal(rows[2].actual_progress, null, 'Empty string should be null, not 0');
  
  // Verify Task 4: 75% is 0.75
  assert.equal(rows[3].actual_progress, 0.75, '75% should be 0.75');
  
  // Verify Task 5: 1% string is 0.01 (NOT 1.00!)
  assert.equal(rows[4].actual_progress, 0.01, '1% string should be 0.01');

  console.log('Testing fail-closed on malformed progress...');
  state.sheets['ติดตามความคืบหน้าP6'] = [
    scheduleHeaders,
    ['1', 'Structure', 'Malformed Task', 'F1', 'INVALID_TEXT', 'In progress', '', '', '01/11/2026']
  ];
  const malformedRes = await api.POST(request('kind=schedule&project=AV-P6'));
  assert.equal(malformedRes.status, 500);
  assert.match(malformedRes.data.error, /Invalid actual progress value at row 2/);

  console.log('PASS: All schedule progress preservation and fail-closed tests passed successfully!');
}

runTests().catch(err => {
  console.error(err);
  process.exitCode = 1;
});


// Villa Progress overview must follow the Excel duration-weighted dashboard,
// including the project summary row; this must not change the task table or sync.
{
  const source = fs.readFileSync(path.join(__dirname, '../lib/villaMasterProgress.ts'), 'utf8');
  const compiled = stripTypeScriptTypes(source.replace(/^export /gm, ''));
  const { isVillaMasterPlot, villaMasterProgress, villaProgressPct } = new Function(compiled + '\nreturn {isVillaMasterPlot,villaMasterProgress,villaProgressPct}')();
  for (const code of ['AV-P6','AV-P7','AV-P8','AV-P9']) assert.equal(isVillaMasterPlot(code),true);
  for (const code of ['AV-P3','AV-P60','AV-P10','AC-A',null]) assert.equal(isVillaMasterPlot(code),false);
  const rows = [
    {source_task_no:'1',planned_duration_days:7,actual_progress:.8,imported_plan_progress:1,current_plan_progress:1},
    {source_task_no:'2',planned_duration_days:90,actual_progress:.4,imported_plan_progress:.9,current_plan_progress:1},
    {source_task_no:'3',planned_duration_days:3,actual_progress:1,imported_plan_progress:0,current_plan_progress:1},
    {source_task_no:'4',planned_duration_days:0,actual_progress:1,imported_plan_progress:1,current_plan_progress:1}
  ];
  const original = JSON.stringify(rows);
  const result = villaMasterProgress(rows);
  assert.equal(villaProgressPct(result.actual), '44.60%');
  assert.equal(villaProgressPct(result.plan), '88.00%');
  assert.equal(JSON.stringify(rows), original, 'Read-only calculation must not mutate task data');
  assert.equal(villaMasterProgress([]),null);
  assert.equal(villaMasterProgress([{planned_duration_days:0,actual_progress:1,imported_plan_progress:1}]),null);
  for (const file of ['../app/page.tsx','../components/SchedulePlanActualV41.tsx','../app/projects/[id]/page.tsx']) {
    const ui=fs.readFileSync(path.join(__dirname,file),'utf8');
    assert.match(ui,/isVillaMasterPlot/);
    assert.match(ui,/villaMasterProgress/);
    assert.match(ui,/villaProgressPct/);
  }
  console.log('Villa weighted Master progress, zero duration, exact scope and read-only regression PASS');
}

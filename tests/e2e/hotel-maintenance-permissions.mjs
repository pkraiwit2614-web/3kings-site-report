// Real local Supabase Auth + actual Hotel Maintenance migrations + Next.js browser/API.
// This test is additive to the existing CI local Viewer suite. Never use hosted data.
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {createClient} from '@supabase/supabase-js'
import {chromium} from 'playwright'

const APP='http://127.0.0.1:3010', DB='http://127.0.0.1:54321'
assert.equal(process.env.API_URL,DB,'BLOCK_NONLOCAL_API')
assert.equal(process.env.NEXT_PUBLIC_SUPABASE_URL,DB,'BLOCK_NONLOCAL_APP')
const key=process.env.ANON_KEY, serviceKey=process.env.SERVICE_ROLE_KEY
assert.ok(key&&serviceKey,'BLOCK_MISSING_LOCAL_CREDENTIALS')
const dbContainer='supabase_db_3kings_ci_viewer_e2e'
function sql(input) {
  const p=spawnSync('docker',['exec','-i',dbContainer,'psql','-U','postgres','-d','postgres','-X','-v','ON_ERROR_STOP=1'],{input,encoding:'utf8'})
  if(p.status!==0)throw Error('LOCAL_SQL_FAILED: '+String(p.stderr||p.error||'').slice(0,1500))
  return p.stdout
}
const migration=name=>readFileSync('supabase/migrations/'+name,'utf8')
const hmMigration=migration('20261209140400_hotel_maintenance_permission_matrix.sql')
const unlockMigration=migration('20261210164100_hotel_maintenance_unlock_role_matrix.sql')
const newlyUnlocked=['viewer','purchase','defect_contributor','defect_editor']
const editable=['admin','viewer_editor',...newlyUnlocked]
// Extract the existing owner-only save/history RPC verbatim, without running its unrelated
// production policy migration. Test-only fixtures provide its audit tables.
const matrixMigration=migration('20261014231301_editable_role_permission_matrix_preserve_defaults.sql')
const saveStart=matrixMigration.indexOf('CREATE OR REPLACE FUNCTION public.role_permission_matrix_save(')
const saveEnd=matrixMigration.indexOf('-- Invoker RPCs cannot resolve names',saveStart)
assert.ok(saveStart>=0&&saveEnd>saveStart,'LOCAL_MATRIX_RPC_SOURCE_MISSING')
const ownerRpc=matrixMigration.slice(saveStart,saveEnd)
const ownerId=readFileSync('lib/accessControl.ts','utf8').match(/export const OWNER_USER_ID='([0-9a-f-]+)'/)?.[1]
assert.ok(ownerId,'OWNER_ID_SOURCE_MISSING')
const ticket='11111111-5555-4555-8555-111111111111'
const label='CI-ONLY HM SYNTHETIC REPAIR'
const initial=sql([
  'CREATE TEMP TABLE hm_before AS SELECT * FROM private.role_permission_matrix;',
  'CREATE TEMP TABLE hm_revision_before AS SELECT revision FROM private.role_permission_revision;',
  migration('20261209100000_hotel_maintenance_foundation.sql'),
  migration('20261209110000_hotel_maintenance_capture.sql'),
  migration('20261209115340_hotel_maintenance_ops.sql'),
  hmMigration,
  'DO $$ BEGIN IF (SELECT count(*) FROM private.role_permission_matrix WHERE module=\'hotel_maintenance\')<>7 THEN RAISE EXCEPTION \'HM_ROW_COUNT\'; END IF; IF (SELECT revision FROM private.role_permission_revision)<>(SELECT revision+1 FROM hm_revision_before) THEN RAISE EXCEPTION \'HM_REVISION\'; END IF; END $$;',
  hmMigration,
  'DO $$ BEGIN IF (SELECT revision FROM private.role_permission_revision)<>(SELECT revision+1 FROM hm_revision_before) THEN RAISE EXCEPTION \'HM_IDEMPOTENCE\'; END IF; IF EXISTS ((SELECT * FROM hm_before EXCEPT SELECT * FROM private.role_permission_matrix WHERE module<>\'hotel_maintenance\') UNION ALL (SELECT * FROM private.role_permission_matrix WHERE module<>\'hotel_maintenance\' EXCEPT SELECT * FROM hm_before)) THEN RAISE EXCEPTION \'HM_UNRELATED_MATRIX_CHANGE\'; END IF; END $$;',
  'CREATE TEMP TABLE hm_unlock_before AS SELECT * FROM private.role_permission_matrix;',
  unlockMigration,
  "DO $hm_unlock$ BEGIN IF (SELECT count(*) FROM private.role_permission_matrix WHERE module='hotel_maintenance' AND role IN ('viewer','purchase','defect_contributor','defect_editor') AND NOT locked AND level='view' AND default_level='view')<>4 THEN RAISE EXCEPTION 'HM_UNLOCK_DEFAULTS'; END IF; IF (SELECT revision FROM private.role_permission_revision)<>(SELECT revision+2 FROM hm_revision_before) THEN RAISE EXCEPTION 'HM_UNLOCK_REVISION'; END IF; IF EXISTS ((SELECT * FROM hm_unlock_before WHERE module<>'hotel_maintenance' OR role IN ('owner','admin','viewer_editor') EXCEPT SELECT * FROM private.role_permission_matrix WHERE module<>'hotel_maintenance' OR role IN ('owner','admin','viewer_editor')) UNION ALL (SELECT * FROM private.role_permission_matrix WHERE module<>'hotel_maintenance' OR role IN ('owner','admin','viewer_editor') EXCEPT SELECT * FROM hm_unlock_before WHERE module<>'hotel_maintenance' OR role IN ('owner','admin','viewer_editor'))) THEN RAISE EXCEPTION 'HM_UNLOCK_UNRELATED_CHANGE'; END IF; END $hm_unlock$;",
  unlockMigration,
  "DO $hm_unlock$ BEGIN IF (SELECT revision FROM private.role_permission_revision)<>(SELECT revision+2 FROM hm_revision_before) THEN RAISE EXCEPTION 'HM_UNLOCK_IDEMPOTENCE'; END IF; END $hm_unlock$;",
  "INSERT INTO public.hotel_maintenance_sources(source_id,source_kind) VALUES ('hm-ci-import','manual_import');",
  "INSERT INTO public.hotel_maintenance_tickets(ticket_id,case_key,source_id,location,title,reported_at) VALUES ('"+ticket+"','HM-CI-001','hm-ci-import','T001','"+label+"',now());",
  migration('20261211095000_hotel_maintenance_review_idempotency.sql'),
  "INSERT INTO public.hotel_maintenance_messages(message_key,source_id,source_kind,event_at,message_type,message_text) VALUES ('hm-ci-smart-new','hm-ci-import','manual_import',now(),'text','CI new smart repair'),('hm-ci-smart-link','hm-ci-import','manual_import',now(),'text','CI follow-up smart repair'),('hm-ci-smart-reject','hm-ci-import','manual_import',now(),'text','CI unrelated smart message');",
  "INSERT INTO public.hotel_maintenance_review_queue(message_key,review_state,proposed_fields,matched_ticket_id) VALUES ('hm-ci-smart-new','proposed','{\"action\":\"new_candidate\",\"summary\":\"CI smart new\",\"location\":\"T002\",\"category\":\"hvac\",\"urgency\":\"urgent\"}',NULL),('hm-ci-smart-link','proposed','{\"action\":\"followup_candidate\",\"summary\":\"CI smart follow-up\",\"location\":\"T001\"}','"+ticket+"'),('hm-ci-smart-reject','proposed','{\"action\":\"unrelated\",\"summary\":\"CI smart unrelated\"}',NULL);",
  "CREATE TABLE private.role_permission_history(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, revision bigint NOT NULL, changed_at timestamptz NOT NULL DEFAULT now(),changed_by uuid NOT NULL,changes jsonb NOT NULL);",
  "CREATE TABLE public.activity_logs(user_id uuid,client_session_id uuid,event_type text,path text,action text,target text,metadata jsonb);",
  ownerRpc,
  "NOTIFY pgrst, 'reload schema';"
].join('\n'))
assert.ok(initial.includes('INSERT'))
console.log('PASS_HM_ACTUAL_MIGRATIONS_IDEMPOTENCE_REVISION_EXISTING_MATRIX')
const authOptions={auth:{persistSession:false,autoRefreshToken:false}}
const service=createClient(DB,serviceKey,authOptions)
const password=randomBytes(28).toString('base64url'),suffix=randomBytes(7).toString('hex')
console.log('::add-mask::'+password)
async function make(role) {
  const email='hm-ci-'+role.replaceAll('_','-')+'-'+suffix+'@gmail.com'
  const profileRole=role==='owner'?'manager':role
  const {data,error}=await service.auth.admin.createUser({email,password,email_confirm:true,...(role==='owner'?{id:ownerId}:{}),app_metadata:{app_role:profileRole,provisioned_by_admin:true}})
  assert.ok(!error&&data?.user?.id,'LOCAL_AUTH_CREATE_'+role)
  if(role==='owner')assert.equal(data.user.id,ownerId,'LOCAL_OWNER_ID_MISMATCH')
  const p=await service.from('profiles').insert({user_id:data.user.id,full_name:'CI-ONLY HM',role:profileRole,active:true,email})
  assert.ok(!p.error,'LOCAL_PROFILE_'+role)
  const client=createClient(DB,key,authOptions)
  const login=await client.auth.signInWithPassword({email,password})
  assert.ok(!login.error&&login.data?.session?.access_token,'LOCAL_AUTH_LOGIN_'+role)
  return {email,client,token:login.data.session.access_token}
}
const users={}
for(const r of ['owner','admin','viewer_editor','viewer','purchase','defect_contributor','defect_editor'])users[r]=await make(r)
const evidence=[]
mkdirSync('tests/e2e/artifacts',{recursive:true})
async function setLevel(role,level) {
  assert.ok(editable.includes(role)&&['none','view','manage'].includes(level))
  const before=await users.owner.client.rpc('role_permission_matrix_read')
  assert.ok(!before.error,'OWNER_MATRIX_READ')
  const changed=await users.owner.client.rpc('role_permission_matrix_save',{
    p_expected_revision:before.data.revision,p_changes:[{role,module:'hotel_maintenance',level}]
  })
  assert.ok(!changed.error,'OWNER_MATRIX_SAVE')
  assert.equal(changed.data.rows.find(r=>r.role===role&&r.module==='hotel_maintenance').level,level)
  assert.deepEqual(changed.data.rows.filter(r=>r.module!=='hotel_maintenance'),before.data.rows.filter(r=>r.module!=='hotel_maintenance'))
}
const browser=await chromium.launch({headless:true})
try{
  const anon=await fetch(APP+'/api/hotel-maintenance')
  assert.equal(anon.status,401)
  const anonRPC=await createClient(DB,key,authOptions).rpc('hotel_maintenance_dashboard_read')
  assert.ok(anonRPC.error,'anonymous direct RPC denied')
  async function check(role,level,ui) {
    const u=users[role],allowed=level!=='none',manage=level==='manage'
    const headers={Authorization:'Bearer '+u.token,'Content-Type':'application/json'}
    const res=await fetch(APP+'/api/hotel-maintenance',{headers})
    assert.equal(res.status,allowed?200:403,role+' '+level+' dashboard API')
    if(allowed){const data=await res.json();assert.equal(data.canManage,manage);assert.ok(data.tickets.some(t=>t.ticket_id===ticket))}
    const rpc=await u.client.rpc('hotel_maintenance_dashboard_read')
    if(allowed)assert.ok(!rpc.error&&rpc.data.tickets.some(t=>t.ticket_id===ticket),'actual RPC view')
    else assert.match(rpc.error?.message||'',/HOTEL_MAINTENANCE_FORBIDDEN/)
    const patch={site_inspection_notes:'CI-ONLY '+role+' '+level}
    const apiWrite=await fetch(APP+'/api/hotel-maintenance/tickets/'+ticket,{method:'PATCH',headers,body:JSON.stringify(patch)})
    assert.equal(apiWrite.status,manage?200:403,role+' '+level+' API write')
    const rpcWrite=await u.client.rpc('hotel_maintenance_ticket_update',{p_ticket_id:ticket,p_patch:patch})
    if(manage)assert.ok(!rpcWrite.error,'actual RPC manage')
    else assert.match(rpcWrite.error?.message||'',/HOTEL_MAINTENANCE_FORBIDDEN/)
    const direct=await u.client.from('hotel_maintenance_tickets').select('ticket_id')
    assert.ok(direct.error,'direct table SELECT must be denied even for manage')
    const directWrite=await u.client.from('hotel_maintenance_tickets').update(patch).eq('ticket_id',ticket)
    assert.ok(directWrite.error,'direct table UPDATE must be denied')
    if(ui){
      const context=await browser.newContext({viewport:{width:1440,height:960}})
      try{
        await context.route('**/*',route=>{
          const url=new URL(route.request().url())
          if(url.origin===APP||url.origin===DB)return route.continue()
          return route.abort('blockedbyclient')
        })
        const page=await context.newPage()
        page.setDefaultTimeout(30000)
        await page.goto(APP+'/login',{waitUntil:'domcontentloaded'})
        await page.getByPlaceholder('เช่น USER01').fill(u.email)
        await page.getByPlaceholder('กรอกรหัสผ่าน').fill(password)
        await page.getByRole('button',{name:'เข้าสู่ระบบ'}).click()
        await page.waitForURL(x=>x.pathname!=='/login',{timeout:35000})
        await page.goto(APP+'/hotel-maintenance',{waitUntil:'domcontentloaded'})
        if(allowed){
          await page.getByText(label,{exact:true}).first().waitFor()
          assert.ok(await page.locator('a[href="/hotel-maintenance"]').count()>0,'HM navigation missing')
          await page.getByRole('button',{name:'รายละเอียด',exact:true}).first().click()
          const save=page.getByRole('button',{name:'บันทึกการอัปเดต',exact:true})
          await save.waitFor()
          assert.equal(await save.isEnabled(),manage,'ticket edit control permission')
          await page.getByRole('button',{name:'ยกเลิก',exact:true}).click()
          await page.getByRole('button',{name:/^รอตรวจสอบ \(/}).click()
          const importButton=page.getByRole('button',{name:'นำเข้าแชท LINE ย้อนหลัง'})
          assert.equal(await importButton.count(),manage?1:0)
          assert.equal(await page.getByRole('button',{name:'เลือกข้อเสนอที่พร้อมในผลค้นหา'}).count(),manage?1:0)
          if(role==='owner' && manage) {
            // Real authenticated mobile viewport; never write production data.
            for(const width of [320,390,430]){
              await page.setViewportSize({width,height:844})
              const contained=async(selector)=> {
                const box=await page.locator(selector).first().boundingBox()
                assert.ok(box && box.x>=-1 && box.x+box.width<=width+1,selector+' overflows at '+width)
              }
              await page.getByRole('button',{name:/^ทะเบียนงานแจ้งซ่อม \(/}).click()
              await contained('.hm-page')
              await contained('.hm-table')
              assert.ok(await page.locator('.hm-table').evaluate(el=>el.scrollWidth>el.clientWidth),'table must scroll internally')
              const moved=await page.locator('.hm-table').evaluate(el=>{el.scrollLeft=el.scrollWidth;const moved=el.scrollLeft>0;el.scrollLeft=0;return moved})
              assert.ok(moved,'table horizontal scrolling unavailable')
              assert.equal(await page.locator('.hm-kpis').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),2)
              await page.getByRole('button',{name:'รายละเอียด',exact:true}).first().click()
              await contained('.hm-modal-panel')
              const formLayout=await page.locator('.hm-modal-panel fieldset').evaluate(el=>{
                const items=Array.from(el.children).map(child=>child.getBoundingClientRect())
                const style=getComputedStyle(el)
                return {display:style.display,direction:style.flexDirection,stacked:items.every((box,i)=>i===0||(Math.abs(box.x-items[0].x)<2&&box.y>=items[i-1].bottom-1)),contained:items.every(box=>box.left>=-1&&box.right<=innerWidth+1)}
              })
              assert.deepEqual(formLayout,{display:'flex',direction:'column',stacked:true,contained:true},'mobile ticket fields must be one vertical column at '+width)
              await page.getByRole('button',{name:'ยกเลิก',exact:true}).click()
              await page.getByRole('button',{name:/^รอตรวจสอบ \(/}).click()
              await contained('.hm-review-card')
              await contained('.hm-review-controls select')
              await page.getByRole('checkbox',{name:'เลือกรายการ CI smart new'}).waitFor()
              await page.screenshot({path:'tests/e2e/artifacts/hm-mobile-review-'+width+'.png',fullPage:true})
              await page.getByRole('button',{name:'นำเข้าแชท LINE ย้อนหลัง'}).click()
              await contained('.hm-modal-panel')
              await page.getByRole('button',{name:'ปิด',exact:true}).click()
              await page.getByRole('button',{name:'รายงานสรุป',exact:true}).click()
              await contained('.hm-summary-group')
              await page.getByRole('button',{name:/^รอตรวจสอบ \(/}).click()
            }
            await page.setViewportSize({width:1440,height:960})
            console.log('PASS_HM_MOBILE_320_390_430_LAYOUT_AND_CONTROLS')
            await page.getByRole('checkbox',{name:'เลือกรายการ CI smart new'}).waitFor()
            assert.ok(await page.getByText('เร่งด่วนมาก',{exact:true}).count()>=1)
            await page.locator('div.shadow-sm').filter({has:page.getByRole('checkbox',{name:'เลือกรายการ CI smart new'})}).getByLabel('หัวข้องาน',{exact:true}).fill('CI smart edited repair')
            await page.getByRole('button',{name:'เลือกข้อเสนอที่พร้อมในผลค้นหา'}).click()
            await page.getByRole('button',{name:'ตรวจทานรายการที่เลือก (3)',exact:true}).click()
            await page.getByRole('button',{name:'ยืนยันบันทึกรายการที่เลือก',exact:true}).click()
            await page.getByText('บันทึกสำเร็จ 3/3 รายการ',{exact:true}).waitFor()
            const read=await u.client.rpc('hotel_maintenance_dashboard_read')
            assert.ok(!read.error)
            assert.equal(read.data.tickets.filter(t=>t.title==='CI smart edited repair').length,1)
            assert.equal(read.data.tickets.find(t=>t.ticket_id===ticket).followup_count,1)
            const retry=await u.client.rpc('hotel_maintenance_review_decide',{p_message_key:'hm-ci-smart-new',p_decision:'approve_new',p_new_ticket:{title:'CI duplicate'}})
            assert.match(retry.error?.message||'',/invalid_review_already_decided/)
            const retryLink=await u.client.rpc('hotel_maintenance_review_decide',{p_message_key:'hm-ci-smart-link',p_decision:'approve_link',p_ticket_id:ticket})
            assert.match(retryLink.error?.message||'',/invalid_review_already_decided/)
            const again=await u.client.rpc('hotel_maintenance_dashboard_read')
            assert.equal(again.data.tickets.find(t=>t.ticket_id===ticket).followup_count,1)
            assert.equal(again.data.tickets.filter(t=>t.title==='CI smart edited repair').length,1)
            console.log('PASS_HM_SMART_BATCH_EDIT_LINK_REJECT_REPLAY')
          }
        }else{
          // AccessBoundary redirects denied routes to the server-selected allowed landing page.
          const routeGate=await fetch(APP+'/api/access-control?path=%2Fhotel-maintenance',{headers})
          const gate=await routeGate.json()
          assert.equal(routeGate.status,403,'direct route authorization')
          assert.equal(gate.allowed,false)
          assert.ok(gate.redirect&&gate.redirect!=='/hotel-maintenance'&&gate.redirect!=='/login')
          await page.waitForURL(x=>x.pathname===gate.redirect,{timeout:30000,waitUntil:'domcontentloaded'})
          await page.locator('body').waitFor()
          await page.getByText('กำลังตรวจสอบสิทธิ์…',{exact:true}).waitFor({state:'hidden'})
          assert.equal(await page.locator('a[href="/hotel-maintenance"]').count(),0,'denied navigation')
          assert.equal(await page.getByText(label,{exact:true}).count(),0)
        }
        await page.screenshot({path:'tests/e2e/artifacts/hm-'+role+'-'+level+'.png',fullPage:true})
      }finally{await context.close()}
    }
    evidence.push({role,level,api:'PASS',rpc:'PASS',direct_table_denial:'PASS',browser:ui?'PASS':'NOT_RUN'})
    console.log('PASS_HM_'+role+'_'+level)
  }
  await check('owner','manage',true)
  const matrix=await users.owner.client.rpc('role_permission_matrix_read')
  assert.ok(!matrix.error)
  const locked=await users.owner.client.rpc('role_permission_matrix_save',{p_expected_revision:matrix.data.revision,p_changes:[{role:'owner',module:'hotel_maintenance',level:'none'}]})
  assert.match(locked.error?.message||'',/PROTECTED_PERMISSION/)
  for(const role of newlyUnlocked){
    const cell=matrix.data.rows.find(r=>r.role===role&&r.module==='hotel_maintenance')
    assert.equal(cell.locked,false)
    assert.equal(cell.level,'view')
    assert.equal(cell.default_level,'view')
    await check(role,'view',true)
    const forbidden=await users[role].client.rpc('role_permission_matrix_save',{p_expected_revision:matrix.data.revision,p_changes:[{role,module:'hotel_maintenance',level:'manage'}]})
    assert.match(forbidden.error?.message||'',/OWNER_ONLY/)
  }
  const nonOwner=await users.admin.client.rpc('role_permission_matrix_save',{p_expected_revision:matrix.data.revision,p_changes:[{role:'admin',module:'hotel_maintenance',level:'none'}]})
  assert.match(nonOwner.error?.message||'',/OWNER_ONLY/)
  // Exercise the actual owner settings page, including confirmation and readback.
  const ownerContext=await browser.newContext({viewport:{width:1440,height:960}})
  try{
    await ownerContext.route('**/*',route=>[APP,DB].includes(new URL(route.request().url()).origin)?route.continue():route.abort('blockedbyclient'))
    const page=await ownerContext.newPage()
    page.setDefaultTimeout(30000)
    await page.goto(APP+'/login',{waitUntil:'domcontentloaded'})
    await page.getByPlaceholder('เช่น USER01').fill(users.owner.email)
    await page.getByPlaceholder('กรอกรหัสผ่าน').fill(password)
    await page.getByRole('button',{name:'เข้าสู่ระบบ'}).click()
    await page.waitForURL(x=>x.pathname!=='/login',{timeout:35000})
    await page.goto(APP+'/users',{waitUntil:'domcontentloaded'})
    await page.getByRole('button',{name:'Permission Matrix',exact:true}).click()
    const row=page.getByRole('row').filter({has:page.getByRole('rowheader',{name:'Hotel Maintenance',exact:true})})
    await row.waitFor()
    const selects=row.locator('select')
    await selects.first().waitFor()
    assert.equal(await selects.count(),6,'expected all six non-owner Hotel Maintenance cells editable')
    await selects.first().selectOption('view')
    await row.getByLabel('Viewer / Hotel Maintenance',{exact:true}).selectOption('manage')
    await page.getByRole('button',{name:/ตรวจสอบก่อนบันทึก/}).click()
    await page.getByRole('button',{name:'ยืนยันบันทึกสิทธิ์'}).click()
    await page.getByText('บันทึกสิทธิ์แล้ว ระบบตรวจสิทธิ์ใหม่ที่ฐานข้อมูลทันที',{exact:true}).waitFor()
    const result=await users.owner.client.rpc('role_permission_matrix_read')
    assert.equal(result.data.rows.find(r=>r.role==='admin'&&r.module==='hotel_maintenance').level,'view')
    assert.equal(result.data.rows.find(r=>r.role==='viewer'&&r.module==='hotel_maintenance').level,'manage')
    await page.screenshot({path:'tests/e2e/artifacts/hm-owner-matrix.png',fullPage:true})
  }finally{await ownerContext.close()}
  evidence.push({role:'owner',matrix_ui:'PASS',protected_cells:'PASS',non_owner_save_denied:'PASS'})
  for(const role of ['admin','viewer_editor'])for(const level of ['manage','view','none']){await setLevel(role,level);await check(role,level,true)}
  for(const role of newlyUnlocked)for(const level of ['manage','none','view']){await setLevel(role,level);await check(role,level,level!=='view')}
  // Reapplying the migration must not overwrite an Owner's subsequent permission edit.
  await setLevel('viewer','none')
  sql(unlockMigration)
  const afterReplay=await users.owner.client.rpc('role_permission_matrix_read')
  assert.equal(afterReplay.data.rows.find(r=>r.role==='viewer'&&r.module==='hotel_maintenance').level,'none')
  await setLevel('viewer','view')
  // Simulate a role granted only Hotel Maintenance while retired legacy rights remain.
  // This runs AFTER the existing 7-role checks; only disposable local fixtures are changed.
  sql("INSERT INTO private.role_permission_matrix(role,module,level,default_level,locked) SELECT 'admin',module,CASE WHEN module IN ('hotel','workplan','calendar') THEN 'view' ELSE 'none' END,'none',false FROM private.role_permission_matrix WHERE role='viewer' AND module<>'hotel_maintenance' ON CONFLICT(role,module) DO UPDATE SET level=excluded.level; UPDATE private.role_permission_revision SET revision=revision+1 WHERE id;")
  await setLevel('admin','view')
  const onlyHeaders={Authorization:'Bearer '+users.admin.token}
  const deniedDashboard=await fetch(APP+'/api/access-control?path=%2F',{headers:onlyHeaders})
  assert.equal(deniedDashboard.status,403)
  assert.equal((await deniedDashboard.json()).redirect,'/hotel-maintenance')
  const onlyContext=await browser.newContext({viewport:{width:1440,height:960}})
  try{
    await onlyContext.route('**/*',route=>[APP,DB].includes(new URL(route.request().url()).origin)?route.continue():route.abort('blockedbyclient'))
    const page=await onlyContext.newPage()
    await page.goto(APP+'/login',{waitUntil:'domcontentloaded'})
    await page.getByPlaceholder('เช่น USER01').fill(users.admin.email)
    await page.getByPlaceholder('กรอกรหัสผ่าน').fill(password)
    await page.getByRole('button',{name:'เข้าสู่ระบบ'}).click()
    await page.waitForURL(x=>x.pathname==='/hotel-maintenance',{timeout:45000})
    await page.getByText(label,{exact:true}).first().waitFor({timeout:30000})
    await page.screenshot({path:'tests/e2e/artifacts/hm-admin-only-landing.png',fullPage:true})
  }finally{await onlyContext.close()}
  evidence.push({role:'admin',hotel_maintenance_only_landing:'PASS',retired_legacy_permissions:'PRESERVED'})
  console.log('PASS_HM_ONLY_ACTIVE_LANDING')
  writeFileSync('tests/e2e/artifacts/hm-results.json',JSON.stringify({scope:'isolated Supabase Local; actual HM migrations; synthetic accounts and ticket; owner matrix UI and actual save RPC included; local matrix audit fixture',commit:process.env.GITHUB_SHA,results:evidence},null,2))
  console.log('PASS_HM_LOCAL_PERMISSION_E2E')
}finally{await browser.close()}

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
  "INSERT INTO public.hotel_maintenance_sources(source_id,source_kind) VALUES ('hm-ci-import','manual_import');",
  "INSERT INTO public.hotel_maintenance_tickets(ticket_id,case_key,source_id,location,title,reported_at) VALUES ('"+ticket+"','HM-CI-001','hm-ci-import','T001','"+label+"',now());",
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
  const {data,error}=await service.auth.admin.createUser({email,password,email_confirm:true,app_metadata:{app_role:role,provisioned_by_admin:true}})
  assert.ok(!error&&data?.user?.id,'LOCAL_AUTH_CREATE_'+role)
  const p=await service.from('profiles').insert({user_id:data.user.id,full_name:'CI-ONLY HM',role,active:true,email})
  assert.ok(!p.error,'LOCAL_PROFILE_'+role)
  const client=createClient(DB,key,authOptions)
  const login=await client.auth.signInWithPassword({email,password})
  assert.ok(!login.error&&login.data?.session?.access_token,'LOCAL_AUTH_LOGIN_'+role)
  return {email,client,token:login.data.session.access_token}
}
const users={}
for(const r of ['admin','viewer_editor','viewer','purchase','defect_contributor','defect_editor'])users[r]=await make(r)
const evidence=[]
mkdirSync('tests/e2e/artifacts',{recursive:true})
function setLevel(role,level) {
  assert.ok(['admin','viewer_editor'].includes(role)&&['none','view','manage'].includes(level))
  sql("UPDATE private.role_permission_matrix SET level='"+level+"' WHERE role='"+role+"' AND module='hotel_maintenance'; UPDATE private.role_permission_revision SET revision=revision+1 WHERE id;")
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
          const importButton=page.getByRole('button',{name:'นำเข้าแชท LINE ย้อนหลัง'})
          assert.equal(await importButton.count(),manage?1:0)
        }else{
          await Promise.race([
            page.waitForURL(x=>x.pathname==='/no-access',{timeout:30000}),
            page.getByText('ไม่มีสิทธิ์เข้าถึง Hotel Maintenance',{exact:true}).waitFor()
          ])
          assert.equal(await page.locator('a[href="/hotel-maintenance"]').count(),0,'denied navigation')
          assert.equal(await page.getByText(label,{exact:true}).count(),0)
        }
        await page.screenshot({path:'tests/e2e/artifacts/hm-'+role+'-'+level+'.png',fullPage:true})
      }finally{await context.close()}
    }
    evidence.push({role,level,api:'PASS',rpc:'PASS',direct_table_denial:'PASS',browser:ui?'PASS':'NOT_RUN'})
    console.log('PASS_HM_'+role+'_'+level)
  }
  for(const role of ['admin','viewer_editor'])for(const level of ['manage','view','none']){setLevel(role,level);await check(role,level,true)}
  for(const role of ['viewer','purchase','defect_contributor','defect_editor'])await check(role,'none',role==='viewer')
  writeFileSync('tests/e2e/artifacts/hm-results.json',JSON.stringify({scope:'isolated Supabase Local; actual HM migrations; synthetic accounts and ticket; owner UI not covered',commit:process.env.GITHUB_SHA,results:evidence},null,2))
  console.log('PASS_HM_LOCAL_PERMISSION_E2E')
}finally{await browser.close()}

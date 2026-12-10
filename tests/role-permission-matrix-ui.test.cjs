const fs = require('node:fs')
const assert = require('node:assert/strict')
const ts = require('typescript')
const vm = require('node:vm')

// Verify the display matrix is derived from existing access-control functions.
// These checks do not change or grant any permissions.
const accessModule = {exports:{}}
const roleModule = {exports:{}}
const accessSrc = fs.readFileSync('lib/accessControl.ts','utf8')
vm.runInNewContext(ts.transpileModule(accessSrc,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{module:accessModule,exports:accessModule.exports})
const roleSrc = fs.readFileSync('lib/rolePreview.ts','utf8')
vm.runInNewContext(ts.transpileModule(roleSrc,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,{module:roleModule,exports:roleModule.exports})
const a=accessModule.exports, labels=roleModule.exports.ROLE_PREVIEW_LABELS
const matrixSrc = fs.readFileSync('components/RolePermissionMatrix.tsx','utf8')
const usersSrc = fs.readFileSync('app/users/page.tsx','utf8')
assert.match(usersSrc,/<OwnerOnlyGate><AppShell><UsersContent/)
assert.match(usersSrc,/activeTab==='matrix'/)
assert.match(usersSrc,/<RolePermissionMatrix\/>/)
assert.match(usersSrc,/<ActivityLogPanel profiles={rows}\/>/)
assert.match(matrixSrc,/canAccessPath\(role, section.path\)/)
assert.match(matrixSrc,/MATRIX_SECTIONS\.map/)
assert.match(matrixSrc,/MATRIX_ROLES\.map/)
assert.match(matrixSrc,/readOnly: true/)
assert.match(matrixSrc,/canManage: canManageMaterialsTools/)
assert.match(matrixSrc,/canManage: canEditCalendar/)
assert.match(matrixSrc,/canManage: canEditProcurement/)
assert.match(matrixSrc,/canManage: canEditDefect/)
assert.match(matrixSrc,/canManage: canManageLabour/)
assert.match(usersSrc,/<option value="defect_contributor">Defect Viewer<\/option>/)
assert.match(usersSrc,/<option value="defect_editor">Defect Contributor<\/option>/)
assert.equal(labels.defect_contributor,'Defect Viewer')
assert.equal(labels.defect_editor,'Defect Contributor')
const roles=['owner','admin','viewer','viewer_editor','purchase','defect_contributor','defect_editor']
const rights={
  '/schedule':r=>a.canEditSchedule(r),
  '/reports':r=>a.canEditSiteOperations(r),
  '/defect-flow':r=>a.canEditDefect(r),
  '/hotel-room-status':r=>r==='owner'||r==='defect_editor',
  '/materials':r=>a.canManageMaterialsTools(r),
  '/procurement':r=>a.canEditProcurement(r),
  '/calendar':r=>a.canEditCalendar(r),
  '/reports/labour':r=>a.canManageLabour(r)
}
for(const role of roles){
  for(const [path,canManage] of Object.entries(rights)){
    const level=!a.canAccessPath(role,path)?'none':canManage(role)?'manage':'view'
    if(role==='purchase'&&path==='/reports/labour')assert.equal(level,'none')
    if(role==='purchase'&&['/materials','/procurement','/calendar'].includes(path))assert.equal(level,'manage')
    if(role==='defect_contributor'&&path==='/defect-flow')assert.equal(level,'view')
    if(role==='defect_editor'&&['/defect-flow','/hotel-room-status'].includes(path))assert.equal(level,'manage')
    if(role!=='owner'&&path==='/users')assert.equal(level,'none')
  }
}
assert.equal(a.canAccessPath('purchase','/users'),false)
assert.equal(a.canAccessPath('viewer_editor','/users'),false)
console.log('Permission Matrix UI labels and role/access regressions passed')

// Hotel Maintenance authorization is independent of reports/defect and fails closed.
assert.equal(a.moduleForPath('/hotel-maintenance'),'hotel_maintenance')
assert.match(matrixSrc,/label: 'Hotel Maintenance', path: '\/hotel-maintenance', canManage: canManageHotelMaintenance/)
for(const role of roles){
  for(const level of ['none','view','manage']){
    const snap={revision:1,rows:[{role,module:'hotel_maintenance',level,default_level:'none',locked:false},{role,module:'reports',level:'none',default_level:'none',locked:false}]}
    assert.equal(a.canAccessPath(role,'/hotel-maintenance',snap),level!=='none')
    assert.equal(a.canManageHotelMaintenance(role,snap),level==='manage')
    assert.equal(a.canAccessPath(role,'/reports',snap),false)
  }
  assert.equal(a.canAccessHotelMaintenance(role,{revision:1,rows:[]}),false)
}
assert.equal(a.canAccessHotelMaintenance(null,{revision:1,rows:[]}),false)
assert.equal(a.canManageHotelMaintenance(null,{revision:1,rows:[]}),false)
for(const role of roles.filter(r=>r!=='owner')){
  const hm={revision:1,rows:[{role,module:'hotel_maintenance',level:'manage',default_level:'view',locked:false}]}
  for(const p of ['/','/defect-flow','/work-order','/contractor-quality','/reports','/reports/labour','/materials','/procurement','/users','/data-health'])assert.equal(a.canAccessPath(role,p,hm),a.canAccessPath(role,p,null),role+' unchanged '+p)
}
console.log('Hotel Maintenance independent permission checks passed')


// Every App Router page has an explicit module or a documented system/retired exemption.
// Adding an unclassified route fails this regression instead of silently omitting it.
const routeMap={
  '/':'dashboard','/wallpaper':'dashboard',
  '/presentation':'presentation','/presentation/condo-defect':'presentation','/site-photos':'presentation',
  '/schedule':'schedule','/reports':'reports','/weekly':'reports','/projects/[id]':'reports',
  '/reports/new':'reports','/reports/[id]/edit':'reports','/reports/quick':'reports',
  '/defect-flow':'defect','/defects':'defect','/defects/common':'defect','/work-order':'defect','/contractor-quality':'defect',
  '/hotel-maintenance':'hotel_maintenance','/materials':'materials','/procurement':'procurement',
  '/contact-book':'contact_book','/reports/labour':'payroll','/users':'users',
  '/data-health':'reconciliation','/photo-mapping':'reconciliation','/data-health/agent-security-qa':'reconciliation'
}
const exempt={
  '/login':'auth','/account':'self-service auth','/reset-password':'self-service auth','/no-access':'denial landing',
  '/agent-access-qa':'authenticated diagnostic: API separately Owner-only',
  '/data-health/agent-sop-preview':'preview-only',
  '/calendar':'retired','/hotel-room-status':'retired','/hotel-work-plan':'retired'
}
const path=require('node:path')
function pages(dir){
  return fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry=>{
    const name=path.join(dir,entry.name)
    return entry.isDirectory()?pages(name):entry.name==='page.tsx'?['/'+path.relative('app',dir).split(path.sep).filter(Boolean).join('/')]:[]
  })
}
assert.deepEqual(pages('app').sort(),[...Object.keys(routeMap),...Object.keys(exempt)].sort(),'classify every page')
const matrixPaths=[...matrixSrc.matchAll(/\{label: '[^']+', path: '([^']+)'/g)].map(m=>m[1])
const matrixModules=new Set(matrixPaths.map(p=>a.moduleForPath(p)))
for(const [p,module] of Object.entries(routeMap)){
  assert.equal(a.moduleForPath(p),module,p)
  assert.ok(matrixModules.has(module),'missing matrix module for '+p)
}
for(const p of ['/calendar','/hotel-room-status','/hotel-work-plan'])assert.match(fs.readFileSync('app'+p+'/layout.tsx','utf8'),/notFound\(\)/)
assert.match(fs.readFileSync('app/data-health/agent-sop-preview/layout.tsx','utf8'),/VERCEL_ENV!=='preview'/)
assert.match(fs.readFileSync('app/api/agent/access-check/route.ts','utf8'),/user\.id!==OWNER_USER_ID/)
assert.match(fs.readFileSync('app/layout.tsx','utf8'),/<AccessBoundary>/)
for(const role of ['admin','viewer_editor']){
  const modules=[...new Set([...Object.values(routeMap),'calendar','hotel','workplan','activity'])]
  const snapshot={revision:10,rows:modules.map(module=>({role,module,level:['calendar','hotel','workplan','hotel_maintenance'].includes(module)?'view':'none',default_level:'none',locked:false}))}
  assert.equal(a.defaultPathForRole(role,snapshot),'/hotel-maintenance')
  snapshot.rows.find(r=>r.module==='hotel_maintenance').level='none'
  assert.equal(a.defaultPathForRole(role,snapshot),'/no-access')
  snapshot.rows.find(r=>r.module==='contact_book').level='view'
  assert.equal(a.defaultPathForRole(role,snapshot),'/contact-book')
}
console.log('PASS_ACTIVE_ROUTE_INVENTORY_AND_RETIRED_LANDING_EXCLUSION')

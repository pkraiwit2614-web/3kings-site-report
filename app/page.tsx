'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import AppShell from '@/components/AppShell'
import PageHeader from '@/components/PageHeader'
import useAccessRole from '@/components/useAccessRole'
import {canAccessPath} from '@/lib/accessControl'
import PrintButton from '@/components/PrintButton'
import StatusBadge from '@/components/StatusBadge'
import DashboardMaterialsStatus from '@/components/DashboardMaterialsStatus'
import DashboardExecutiveInsight from '@/components/DashboardExecutiveInsight'
import { procurementFollowUpStage, procurementStageLabels, sortedProcurementFollowUps } from '@/lib/procurementFollowUp'
import { getSupabase } from '@/lib/supabase'
import { createLiveLoader, requireSuccessfulReads } from '@/lib/liveLoader'
import { pct, dateTH } from '@/lib/format'
import { isVillaMasterPlot, villaMasterProgress, villaProgressPct } from '@/lib/villaMasterProgress'
import { bangkokToday, isUsableActualWorkDate, latestUsableDate } from '@/lib/workDateIntegrity'
import type { Project, ScheduleTask } from '@/lib/types'

type FollowupView = 'critical' | 'delayed' | 'blockers'
type SiteStatusFilter = 'all' | 'ontrack' | 'atrisk' | 'delayed'
type CurvePoint = { label:string; plan:number; actual:number }
type ProjectStat = { p:Project; avgActual:number; avgPlan:number; delayed:number; blockers:number; taskCount:number; variance:number; masterWeighted?:boolean; syncedAt?:string|null }
type DashboardSiteOperation = { id:string; work_date:string; project_name_raw:string|null; area_raw:string|null; total_manpower:number|null; work_detail:string|null; status_text:string|null; next_plan:string|null; mapping_status:string|null; synced_at:string|null; work_date_validation_status?:string|null }
type DashboardSiteOperationProject = { entry_id:string; project_id:string }

function clampPct(v:number){ return Math.max(0,Math.min(100,Math.round(v*100))) }

function dateTimeTH(value:string|null|undefined){
  if(!value)return '-'
  const d=new Date(value)
  if(Number.isNaN(d.getTime()))return '-'
  return new Intl.DateTimeFormat('th-TH',{timeZone:'Asia/Bangkok',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(d)+' น.'
}

function CompletionCurve({data,large=false,onOpen}:{data:CurvePoint[];large?:boolean;onOpen?:()=>void}){
  const [hovered,setHovered]=useState<number|null>(null)
  const width=large?1120:760, height=large?430:245, left=large?58:42, right=large?24:14, top=large?28:12, bottom=large?48:34
  const plotW=width-left-right, plotH=height-top-bottom
  const x=(i:number)=>left+(data.length<=1?0:(i/(data.length-1))*plotW)
  const y=(v:number)=>top+plotH-(Math.max(0,Math.min(100,v))/100)*plotH
  const planPoints=data.map((d,i)=>`${x(i)},${y(d.plan)}`).join(' ')
  const actualPoints=data.map((d,i)=>`${x(i)},${y(d.actual)}`).join(' ')
  const hitW=data.length>1?plotW/(data.length-1):plotW
  const active=hovered===null?null:data[hovered]
  const tooltipW=large?190:160
  const tooltipX=hovered===null?left:Math.max(left+3,Math.min(width-right-tooltipW,x(hovered)-tooltipW/2))
  const tooltipY=top+4
  return <div className="curve-chart-wrap" style={{position:'relative',cursor:onOpen?'zoom-in':'default'}} onClick={onOpen} onKeyDown={e=>{if(onOpen&&(e.key==='Enter'||e.key===' ')){e.preventDefault();onOpen()}}} role={onOpen?'button':undefined} tabIndex={onOpen?0:undefined} aria-label={onOpen?'กราฟ Completion Curve คลิกเพื่อขยาย':undefined}>
    <svg className="curve-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Task completion curve plan versus actual" onMouseLeave={()=>setHovered(null)}>
      {[0,25,50,75,100].map(v=><g key={v}><line x1={left} x2={width-right} y1={y(v)} y2={y(v)} className="curve-grid"/><text x={left-8} y={y(v)+4} textAnchor="end" className="curve-axis-text">{v}%</text></g>)}
      <polyline points={planPoints} fill="none" className="curve-line plan"/>
      <polyline points={actualPoints} fill="none" className="curve-line actual"/>
      {data.map((d,i)=><g key={d.label}>
        <text x={x(i)} y={height-(large?15:10)} textAnchor="middle" className="curve-axis-text">{d.label}</text>
        <circle cx={x(i)} cy={y(d.plan)} r={large?3.5:2.7} fill="var(--navy-2)"/>
        <circle cx={x(i)} cy={y(d.actual)} r={large?3.8:2.9} className="curve-dot"/>
        <rect x={Math.max(left,x(i)-hitW/2)} y={top} width={Math.min(hitW,width-right-Math.max(left,x(i)-hitW/2))} height={plotH} fill="transparent" onMouseEnter={()=>setHovered(i)} onMouseMove={()=>setHovered(i)}/>
      </g>)}
      {active&&hovered!==null&&<g pointerEvents="none">
        <line x1={x(hovered)} x2={x(hovered)} y1={top} y2={height-bottom} stroke="var(--line)" strokeDasharray="4 4"/>
        <circle cx={x(hovered)} cy={y(active.plan)} r={large?7:5.5} fill="var(--navy-2)" stroke="white" strokeWidth="2"/>
        <circle cx={x(hovered)} cy={y(active.actual)} r={large?7:5.5} fill="var(--blue)" stroke="white" strokeWidth="2"/>
        <rect x={tooltipX} y={tooltipY} width={tooltipW} height={large?82:70} rx="9" fill="white" stroke="var(--line)"/>
        <text x={tooltipX+12} y={tooltipY+(large?22:19)} fontSize={large?14:11} fontWeight="800" fill="var(--navy)">{active.label}</text>
        <text x={tooltipX+12} y={tooltipY+(large?43:37)} fontSize={large?13:10} fill="var(--text)">Plan {active.plan}%</text>
        <text x={tooltipX+12} y={tooltipY+(large?63:53)} fontSize={large?13:10} fill="var(--text)">Actual {active.actual}% • Δ {active.actual-active.plan>0?'+':''}{active.actual-active.plan}%</text>
      </g>}
    </svg>
    {onOpen&&<span style={{position:'absolute',right:8,top:7,fontSize:10,fontWeight:800,color:'var(--muted)',background:'rgba(255,255,255,.88)',padding:'4px 7px',borderRadius:8,pointerEvents:'none'}}>เลื่อนดู % • คลิกเพื่อขยาย</span>}
  </div>
}

function SiteAlertRings({delayed,blockers,total}:{delayed:number;blockers:number;total:number}){
  const safe=Math.max(1,total)
  const outer=2*Math.PI*34, inner=2*Math.PI*25
  const delayedLen=Math.min(outer,(delayed/safe)*outer)
  const blockerLen=Math.min(inner,(blockers/safe)*inner)
  return <svg width="92" height="92" viewBox="0 0 92 92" role="img" aria-label={`${delayed} delayed, ${blockers} blockers จาก ${total} งาน`}>
    <g transform="rotate(-90 46 46)">
      <circle cx="46" cy="46" r="34" fill="none" stroke="#edf0f3" strokeWidth="8"/>
      <circle cx="46" cy="46" r="34" fill="none" stroke="var(--amber)" strokeWidth="8" strokeLinecap="round" strokeDasharray={`${delayedLen} ${outer-delayedLen}`} />
      <circle cx="46" cy="46" r="25" fill="none" stroke="#f1eeee" strokeWidth="7"/>
      <circle cx="46" cy="46" r="25" fill="none" stroke="var(--red)" strokeWidth="7" strokeLinecap="round" strokeDasharray={`${blockerLen} ${inner-blockerLen}`} />
    </g>
    <text x="46" y="43" textAnchor="middle" fontSize="16" fontWeight="800" fill="var(--navy)">{total}</text>
    <text x="46" y="56" textAnchor="middle" fontSize="8" fill="var(--muted)">งานทั้งหมด</text>
  </svg>
}

function siteStatusOf(x:{variance:number}){
  if(x.variance>=-0.03) return 'ontrack' as const
  if(x.variance>=-0.10) return 'atrisk' as const
  return 'delayed' as const
}

export default function DashboardPage() {
  const {role}=useAccessRole()
  const canViewSiteOperations=role!==null&&canAccessPath(role,'/reports')
  const [loadError,setLoadError]=useState(false)
  const [projects,setProjects]=useState<Project[]>([])
  const [tasks,setTasks]=useState<ScheduleTask[]>([])
  const [siteOperations,setSiteOperations]=useState<DashboardSiteOperation[]>([])
  const [siteOperationProjects,setSiteOperationProjects]=useState<DashboardSiteOperationProject[]>([])
  const [proc,setProc]=useState<any[]>([])
  const [procurementLinks,setProcurementLinks]=useState<{procurement_item_id:string;project_id:string}[]>([])
  const [syncRuns,setSyncRuns]=useState<any[]>([])
  const [snapshotDays,setSnapshotDays]=useState<any[]>([])
  const [snapshotRows,setSnapshotRows]=useState<any[]>([])
  const [snapshotDate,setSnapshotDate]=useState('')
  const [snapshotLoading,setSnapshotLoading]=useState(false)
  const [snapshotError,setSnapshotError]=useState(false)
  const [snapshotAttempt,setSnapshotAttempt]=useState(0)
  const [disciplineProject,setDisciplineProject]=useState('')
  const [siteStatusFilter,setSiteStatusFilter]=useState<SiteStatusFilter>('all')
  const [followupProject,setFollowupProject]=useState('')
  const [followupView,setFollowupView]=useState<FollowupView>('critical')
  const [curveOpen,setCurveOpen]=useState(false)
  const [loading,setLoading]=useState(true)

  useEffect(()=>{
    let alive=true
    let refreshTimer:number|null=null
    const s=getSupabase()
    const loader=createLiveLoader({
      load:async(signal)=>{
        const [p,t,so,sop,pr,pl,sr,sd]=await Promise.all([
          s.from('projects').select('id,code,name,target_handover,active,sort_order').eq('active',true).order('sort_order').abortSignal(signal),
          s.from('v_schedule_tasks').select('id,project_id,task_name,category,actual_progress,current_plan_progress,current_variance,delay_days,site_status,blocker,next_action,target_close,planned_start,planned_end,actual_start,actual_end,area,source_task_no,contractor,planned_duration_days,imported_plan_progress').abortSignal(signal),
          s.from('site_operations_entries').select('id,work_date,project_name_raw,area_raw,total_manpower,work_detail,status_text,next_plan,mapping_status,synced_at,work_date_validation_status').lte('work_date',bangkokToday()).or('work_date_validation_status.is.null,work_date_validation_status.eq.valid').order('work_date',{ascending:false}).order('source_row',{ascending:false}).limit(300).abortSignal(signal),
          s.from('site_operations_entry_projects').select('entry_id,project_id').limit(1200).abortSignal(signal),
          s.from('procurement_items').select('id,project_id,vendor,item_name,current_status,procurement_status,payment_status,po_no,pr_no,expected_delivery_text,expected_delivery,source_updated_at,updated_at').order('created_at',{ascending:false}).abortSignal(signal),
          s.from('procurement_item_projects').select('procurement_item_id,project_id').abortSignal(signal),
          s.from('drive_sync_runs').select('sync_type,project_code,created_at').eq('status','success').order('created_at',{ascending:false}).limit(30).abortSignal(signal),
          s.from('v_schedule_snapshot_days').select('snapshot_date').order('snapshot_date',{ascending:false}).limit(60).abortSignal(signal)
        ])
        requireSuccessfulReads([p,t,so,sop,pr,pl,sr,sd])
        if(!alive||signal.aborted)return
        setLoadError(false)
        setProjects((p.data||[]) as Project[])
        setTasks((t.data||[]) as ScheduleTask[])
        setSiteOperations((so.data||[]) as DashboardSiteOperation[])
        setSiteOperationProjects((sop.data||[]) as DashboardSiteOperationProject[])
        setProc(pr.data||[])
        setProcurementLinks(pl.data||[])
        setSyncRuns(sr.data||[])
        setSnapshotDays(sd.data||[])
      },
      onError:()=>{if(alive)setLoadError(true)},
      onSettled:()=>{if(alive)setLoading(false)},
    })
    const load=loader.refresh
    const queueLoad=()=>{
      if(refreshTimer)window.clearTimeout(refreshTimer)
      refreshTimer=window.setTimeout(()=>{void load().catch(()=>{})},350)
    }
    void load().catch(()=>{if(alive)setLoading(false)})
    const channel=s.channel('dashboard-live-refresh')
      .on('postgres_changes',{event:'*',schema:'public',table:'projects'},queueLoad)
      .on('postgres_changes',{event:'*',schema:'public',table:'schedule_tasks'},queueLoad)
      .on('postgres_changes',{event:'*',schema:'public',table:'site_operations_entries'},queueLoad)
      .on('postgres_changes',{event:'*',schema:'public',table:'site_operations_entry_projects'},queueLoad)
      .on('postgres_changes',{event:'*',schema:'public',table:'procurement_items'},queueLoad)
      .on('postgres_changes',{event:'*',schema:'public',table:'procurement_item_projects'},queueLoad)
      .on('postgres_changes',{event:'*',schema:'public',table:'drive_sync_runs'},queueLoad)
      .subscribe()
    const refresh=()=>queueLoad()
    const refreshWhenVisible=()=>{if(document.visibilityState==='visible')queueLoad()}
    window.addEventListener('focus',refresh)
    document.addEventListener('visibilitychange',refreshWhenVisible)
    return()=>{
      alive=false
      loader.dispose()
      if(refreshTimer)window.clearTimeout(refreshTimer)
      window.removeEventListener('focus',refresh)
      document.removeEventListener('visibilitychange',refreshWhenVisible)
      void s.removeChannel(channel)
    }
  },[])

  useEffect(()=>{
    setSnapshotError(false)
    setSnapshotRows([])
    if(!snapshotDate){setSnapshotLoading(false);return}
    let alive=true
    setSnapshotLoading(true)
    const loader=createLiveLoader({
      load:async signal=>{
        const result=await getSupabase().from('schedule_task_daily_snapshots').select('snapshot_date,synced_at,project_id,source_identity,source_task_no,category,task_name,area,planned_start,planned_end,actual_progress,current_plan_progress,current_variance,delay_days,site_status,blocker,next_action,source_file').eq('snapshot_date',snapshotDate).abortSignal(signal)
        if(!alive)return
        if(signal.aborted)throw new Error('Snapshot request timed out')
        requireSuccessfulReads([result])
        setSnapshotRows(result.data||[])
      },
      onError:()=>{if(alive)setSnapshotError(true)},
      onSettled:()=>{if(alive)setSnapshotLoading(false)}
    })
    void loader.refresh()
    return()=>{alive=false;loader.dispose()}
  },[snapshotDate,snapshotAttempt])

  useEffect(()=>{
    if(!curveOpen) return
    const close=(e:KeyboardEvent)=>{if(e.key==='Escape')setCurveOpen(false)}
    window.addEventListener('keydown',close)
    return()=>window.removeEventListener('keydown',close)
  },[curveOpen])

  const workTasks=useMemo(()=>tasks.filter(t=>t.source_task_no!=='1'),[tasks])
  const delayedTasks=useMemo(()=>workTasks.filter(t=>(t.delay_days||0)>0&&(t.actual_progress||0)<1),[workTasks])
  const blockerTasks=useMemo(()=>workTasks.filter(t=>Boolean(t.blocker?.trim())&&(t.actual_progress||0)<1),[workTasks])
  const criticalTasks=useMemo(()=>workTasks.filter(t=>((t.delay_days||0)>0||Boolean(t.blocker?.trim()))&&(t.actual_progress||0)<1),[workTasks])

  const portfolioActual=workTasks.length?workTasks.reduce((s,t)=>s+(t.actual_progress||0),0)/workTasks.length:0
  const portfolioPlan=workTasks.length?workTasks.reduce((s,t)=>s+(t.current_plan_progress||0),0)/workTasks.length:0
  const portfolioVariance=portfolioActual-portfolioPlan

  const projectStats=useMemo<ProjectStat[]>(()=>projects.map(p=>{
    const list=workTasks.filter(t=>t.project_id===p.id)
    const master=isVillaMasterPlot(p.code)?villaMasterProgress(tasks.filter(t=>t.project_id===p.id)):null
    const avgActual=master?.actual??(list.length?list.reduce((a,b)=>a+(b.actual_progress||0),0)/list.length:0)
    const avgPlan=master?.plan??(list.length?list.reduce((a,b)=>a+(b.current_plan_progress||0),0)/list.length:0)
    return {p,avgActual,avgPlan,delayed:list.filter(t=>(t.delay_days||0)>0&&(t.actual_progress||0)<1).length,blockers:list.filter(t=>Boolean(t.blocker?.trim())&&(t.actual_progress||0)<1).length,taskCount:list.length,variance:avgActual-avgPlan,masterWeighted:master!==null}
  }),[projects,workTasks,tasks])

  const statusSummary=useMemo(()=>{
    const active=projectStats.filter(x=>x.taskCount>0)
    return {onTrack:active.filter(x=>siteStatusOf(x)==='ontrack').length,atRisk:active.filter(x=>siteStatusOf(x)==='atrisk').length,delayed:active.filter(x=>siteStatusOf(x)==='delayed').length,total:active.length}
  },[projectStats])

  const disciplineTasks=useMemo(()=>disciplineProject?workTasks.filter(t=>t.project_id===disciplineProject):workTasks,[workTasks,disciplineProject])
  const disciplineStats=useMemo(()=>{
    const map=new Map<string,ScheduleTask[]>()
    disciplineTasks.forEach(t=>{const key=t.category||'ไม่ระบุหมวด';map.set(key,[...(map.get(key)||[]),t])})
    return [...map.entries()].map(([category,list])=>({category,count:list.length,plan:list.reduce((s,t)=>s+(t.current_plan_progress||0),0)/list.length,actual:list.reduce((s,t)=>s+(t.actual_progress||0),0)/list.length,delayed:list.filter(t=>(t.delay_days||0)>0&&(t.actual_progress||0)<1).length})).sort((a,b)=>b.count-a.count).slice(0,8)
  },[disciplineTasks])

  const curveData=useMemo(()=>{
    const labels=['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.']
    const denominator=Math.max(1,workTasks.length)
    return labels.map((label,month)=>{
      const end=new Date(Date.UTC(2026,month+1,0,23,59,59))
      const planned=workTasks.filter(t=>t.planned_end&&new Date(`${t.planned_end}T00:00:00Z`)<=end).length
      const actual=workTasks.filter(t=>t.actual_end&&new Date(`${t.actual_end}T00:00:00Z`)<=end).length
      return {label,plan:Math.round(planned/denominator*100),actual:Math.round(actual/denominator*100)}
    })
  },[workTasks])

  const delayedTotal=delayedTasks.length
  const blockersTotal=blockerTasks.length
  const today=bangkokToday()
  const usableSiteOperations=useMemo(()=>siteOperations.filter(row=>isUsableActualWorkDate(row,today)),[siteOperations,today])
  const latestSiteOperationsDate=latestUsableDate(usableSiteOperations,today)
  const latestSiteOperations=useMemo(()=>usableSiteOperations.filter(row=>row.work_date===latestSiteOperationsDate),[usableSiteOperations,latestSiteOperationsDate])
  const siteOpsTodayCount=usableSiteOperations.filter(row=>row.work_date===today).length
  const siteOpsProjectIdsByEntry=useMemo(()=>{
    const map=new Map<string,string[]>()
    for(const link of siteOperationProjects){const list=map.get(link.entry_id)||[];if(!list.includes(link.project_id))list.push(link.project_id);map.set(link.entry_id,list)}
    return map
  },[siteOperationProjects])
  const latestSiteOpsProjectIds=useMemo(()=>Array.from(new Set(latestSiteOperations.flatMap(row=>siteOpsProjectIdsByEntry.get(row.id)||[]))),[latestSiteOperations,siteOpsProjectIdsByEntry])
  const latestManpower=latestSiteOperations.reduce((sum,row)=>sum+(Number(row.total_manpower)||0),0)
  const latestSiteOpsNeedsReview=latestSiteOperations.filter(row=>row.mapping_status==='needs_review'||!(siteOpsProjectIdsByEntry.get(row.id)||[]).length).length
  const latestSiteOpsRisk=useMemo(()=>latestSiteOpsProjectIds.reduce((acc,projectId)=>{
    const stat=projectStats.find(x=>x.p.id===projectId)
    if(stat){acc.delayed+=stat.delayed;acc.blockers+=stat.blockers}
    return acc
  },{delayed:0,blockers:0}),[latestSiteOpsProjectIds,projectStats])
  const procurementProjectIdsByItem=useMemo(()=>{
    const map=new Map<string,string[]>()
    for(const link of procurementLinks){
      const ids=map.get(link.procurement_item_id)||[]
      if(!ids.includes(link.project_id))ids.push(link.project_id)
      map.set(link.procurement_item_id,ids)
    }
    for(const item of proc){
      if(!item.project_id)continue
      const ids=map.get(item.id)||[]
      if(!ids.includes(item.project_id))ids.push(item.project_id)
      map.set(item.id,ids)
    }
    return map
  },[procurementLinks,proc])
  const openProc=useMemo(()=>sortedProcurementFollowUps(proc,bangkokToday()),[proc])
  const procurementStages=useMemo(()=>openProc.reduce((acc,item)=>{
    const stage=procurementFollowUpStage(item)
    acc[stage]=(acc[stage]||0)+1
    return acc
  },{} as Record<string,number>),[openProc])
  const latestProcurementUpdatedAt=useMemo(()=>proc.reduce<string|null>((latest,item)=>{
    const updated=item.updated_at||null
    return updated&&(!latest||updated>latest)?updated:latest
  },null),[proc])

  const followupTasks=useMemo(()=>{
    const base=followupView==='delayed'?delayedTasks:followupView==='blockers'?blockerTasks:criticalTasks
    const filtered=followupProject?base.filter(t=>t.project_id===followupProject):base
    return [...filtered].sort((a,b)=>(b.delay_days||0)-(a.delay_days||0))
  },[followupView,followupProject,delayedTasks,blockerTasks,criticalTasks])

  const snapshotStats=useMemo<ProjectStat[]>(()=>projects.map(p=>{
    const list=snapshotRows.filter(x=>x.project_id===p.id&&x.source_task_no!=='1')
    if(!list.length)return{p,avgActual:0,avgPlan:0,delayed:0,blockers:0,taskCount:0,variance:0,syncedAt:null}
    const avgActual=list.reduce((s,x)=>s+(Number(x.actual_progress)||0),0)/list.length
    const avgPlan=list.reduce((s,x)=>s+(Number(x.current_plan_progress)||0),0)/list.length
    const syncedAt=[...list].map(x=>x.synced_at).filter(Boolean).sort().at(-1)||null
    return {p,avgActual,avgPlan,delayed:list.filter(x=>(Number(x.delay_days)||0)>0&&(Number(x.actual_progress)||0)<1).length,blockers:list.filter(x=>Boolean(`${x.blocker||''}`.trim())&&(Number(x.actual_progress)||0)<1).length,taskCount:list.length,variance:avgActual-avgPlan,syncedAt}
  }),[projects,snapshotRows])

  const sitePerformanceStats=useMemo(()=>snapshotDate?snapshotStats:projectStats,[snapshotDate,snapshotStats,projectStats])
  const sitePerformanceFiltered=useMemo(()=>sitePerformanceStats.filter(x=>x.taskCount>0&&(siteStatusFilter==='all'||siteStatusOf(x)===siteStatusFilter)),[sitePerformanceStats,siteStatusFilter])
  // A daily snapshot is not automatically complete merely because the schedule sync succeeded.
  const selectedSnapshotMissing=useMemo(()=>snapshotDate===today?projectStats.flatMap(x=>{
    if(!x.taskCount)return []
    const snapshotCount=snapshotRows.filter(row=>row.project_id===x.p.id&&row.source_task_no!=='1').length
    return x.taskCount>snapshotCount?[{code:x.p.code,missing:x.taskCount-snapshotCount}]:[]
  }):[],[snapshotDate,today,projectStats,snapshotRows])
  const latestDataSyncAt=syncRuns[0]?.created_at||null
  const latestScheduleSyncAt=syncRuns.find(x=>x.sync_type==='schedule')?.created_at||null
  const latestMaterialsSyncAt=syncRuns.find(x=>x.sync_type==='materials')?.created_at||null
  const selectedFollowupCode=projects.find(p=>p.id===followupProject)?.code||''
  const followupSyncAt=(selectedFollowupCode?syncRuns.find(x=>x.sync_type==='schedule'&&x.project_code===selectedFollowupCode)?.created_at:null)||latestScheduleSyncAt
  const earliestSnapshotDate=snapshotDays.at(-1)?.snapshot_date||''

  function openFollowup(view:FollowupView){setFollowupView(view);window.setTimeout(()=>document.getElementById('management-followup')?.scrollIntoView({behavior:'smooth',block:'start'}),60)}
  function openSiteStatus(view:Exclude<SiteStatusFilter,'all'>){setSiteStatusFilter(view);setSnapshotDate('');window.setTimeout(()=>document.getElementById('site-performance')?.scrollIntoView({behavior:'smooth',block:'start'}),60)}

  const followupTitle=followupView==='delayed'?'Delayed Tasks':followupView==='blockers'?'Open Blockers':'Construction Alert & Action'
  const followupLinkView=followupView==='delayed'?'delayed':followupView==='blockers'?'blockers':'all'

  // Read-only summaries: reuse the exact aggregates already rendered in dashboard charts.
  const worstProject=[...projectStats].filter(x=>x.taskCount>0).sort((a,b)=>a.variance-b.variance)[0]
  const worstDiscipline=[...disciplineStats].sort((a,b)=>(a.actual-a.plan)-(b.actual-b.plan))[0]
  const riskProject=[...sitePerformanceFiltered].sort((a,b)=>b.delayed-a.delayed)[0]
  const curveForCurrentMonth=today.startsWith('2026-')?curveData[Math.min(11,Math.max(0,Number(today.slice(5,7))-1))]:null

  return <AppShell>
    {loadError&&<div className="panel" role="alert">โหลดข้อมูลไม่สำเร็จ ข้อมูลที่แสดงอาจเป็นข้อมูลเดิม กรุณาลองใหม่ <button type="button" className="button" onClick={()=>window.dispatchEvent(new Event('focus'))}>ลองใหม่</button></div>}
    <PageHeader title="Management Dashboard" subtitle="Construction supervision overview — เห็นความคืบหน้า ความเสี่ยง ทรัพยากร และรายการต้องติดตามจากหน้าเดียว" action={<div className="management-action-grid management-dashboard-actions">
      <div className="management-action-meta"><span>ข้อมูลอัปเดต</span><b>{dateTimeTH(latestDataSyncAt)}</b></div>
      {canViewSiteOperations&&<Link href="/reports" className="button primary management-action-primary">Site Operations</Link>}
      <Link href="/site-photos" className="button management-action-secondary">📷 รูปภาพหน้างาน</Link>
      <PrintButton reportTitle="Management Dashboard"/>
    </div>} />
    {loading?<div className="panel">กำลังโหลดข้อมูล…</div>:<>
      <section className="executive-section">
        <div className="executive-section-title"><span>1</span><div><b>PROJECT KPI SUMMARY</b><small>ภาพรวมโครงการจาก Schedule และข้อมูลหน้างานล่าสุด</small></div></div>
        <div className="executive-kpi-grid">
          <div className="executive-kpi hero"><span>ความคืบหน้ารวม</span><b>{pct(portfolioActual)}</b><small>Plan {pct(portfolioPlan)}</small><em className={portfolioVariance<0?'danger-text':'good-text'}>{portfolioVariance>0?'+':''}{Math.round(portfolioVariance*100)}% variance</em></div>
          <div className="executive-kpi"><span>Active Sites</span><b>{projects.length}</b><small>{statusSummary.total} Site / Plot มี Schedule</small></div>
          <button className="executive-kpi warn" onClick={()=>openFollowup('delayed')}><span>Delayed Tasks</span><b>{delayedTotal}</b><small>คลิกดูรายการงานล่าช้า</small></button>
          <button className="executive-kpi danger" onClick={()=>openFollowup('blockers')}><span>Open Blockers</span><b>{blockersTotal}</b><small>คลิกดูปัญหาที่ยังค้าง</small></button>
          <div className="executive-kpi"><span>Site Ops Today</span><b>{siteOpsTodayCount}</b><small>รายการ Daily Site Report ที่ Sync เข้า Site Operations วันนี้</small></div>
          <div className="executive-kpi"><span>Latest Manpower</span><b>{latestManpower}</b><small>คน • Site Operations {latestSiteOperationsDate?dateTH(latestSiteOperationsDate):'ยังไม่มีข้อมูล'}</small></div>
        </div>
        <div className="portfolio-status-strip">
          <button type="button" onClick={()=>openSiteStatus('ontrack')} style={{border:'1px solid var(--line)',background:'var(--surface)',borderRadius:11,padding:'9px 12px',display:'grid',gridTemplateColumns:'auto 1fr auto',alignItems:'center',gap:8,textAlign:'left',color:'var(--text)'}}><span className="status-dot good-dot"/><b>On Track</b><strong>{statusSummary.onTrack} <span style={{fontSize:10,fontWeight:700}}>Site / Plot</span></strong><small style={{gridColumn:'2/-1',color:'var(--muted)'}}>Δ ≥ -3% • คลิกดูรายละเอียด</small></button>
          <button type="button" onClick={()=>openSiteStatus('atrisk')} style={{border:'1px solid var(--line)',background:'var(--surface)',borderRadius:11,padding:'9px 12px',display:'grid',gridTemplateColumns:'auto 1fr auto',alignItems:'center',gap:8,textAlign:'left',color:'var(--text)'}}><span className="status-dot warn-dot"/><b>At Risk</b><strong>{statusSummary.atRisk} <span style={{fontSize:10,fontWeight:700}}>Site / Plot</span></strong><small style={{gridColumn:'2/-1',color:'var(--muted)'}}>Δ -3% ถึง -10% • คลิกดูรายละเอียด</small></button>
          <button type="button" onClick={()=>openSiteStatus('delayed')} style={{border:'1px solid var(--line)',background:'var(--surface)',borderRadius:11,padding:'9px 12px',display:'grid',gridTemplateColumns:'auto 1fr auto',alignItems:'center',gap:8,textAlign:'left',color:'var(--text)'}}><span className="status-dot bad-dot"/><b>Delayed</b><strong>{statusSummary.delayed} <span style={{fontSize:10,fontWeight:700}}>Site / Plot</span></strong><small style={{gridColumn:'2/-1',color:'var(--muted)'}}>Δ ต่ำกว่า -10% • คลิกดูรายละเอียด</small></button>
        </div>
      </section>

      {workTasks.length>0&&<div role="note" aria-label="Executive Signal" style={{margin:'0 0 18px',display:'flex',gap:12,alignItems:'center',flexWrap:'wrap',padding:'12px 17px',background:'linear-gradient(115deg,#173450,#24526f)',color:'#fff',borderRadius:12}}>
        <b style={{fontSize:11,letterSpacing:'.06em',whiteSpace:'nowrap'}}>EXECUTIVE SIGNAL</b>
        <span style={{fontSize:12.5,lineHeight:1.6}}>{portfolioVariance<0?`ความคืบหน้ารวมต่ำกว่าแผน ${Math.round(-portfolioVariance*100)}%`:portfolioVariance>0?`ความคืบหน้ารวมสูงกว่าแผน ${Math.round(portfolioVariance*100)}%`:'ความคืบหน้ารวมตรงตามแผน'} • {delayedTotal} งานล่าช้า • {blockersTotal} งานติดอุปสรรค</span>
      </div>}
      <div className="dashboard-grid two-main">
        <section className="panel dashboard-module"><div className="module-title"><span>2</span><div><b>PLAN vs ACTUAL PROGRESS</b><small>เทียบความคืบหน้าราย Site / Plot</small></div><Link href="/schedule">เปิด Schedule →</Link></div><div className="portfolio-bars">{projectStats.filter(x=>x.taskCount>0).map(x=>{const villa=x.masterWeighted===true;const plan=villa?Math.max(0,Math.min(100,x.avgPlan*100)):clampPct(x.avgPlan),actual=villa?Math.max(0,Math.min(100,x.avgActual*100)):clampPct(x.avgActual),delta=Math.round(x.variance*100);return <Link href={`/projects/${x.p.id}`} key={x.p.id} className="portfolio-bar-row"><div><b>{x.p.code}</b><small>{x.p.name}</small></div><div className="portfolio-track"><i style={{width:`${actual}%`}}/><em style={{left:`${plan}%`}}/><strong>{villa?villaProgressPct(x.avgActual):`${actual}%`}</strong></div><div className="portfolio-bar-meta"><span>{villa?'Plan (Master)':'Plan'} {villa?villaProgressPct(x.avgPlan):`${plan}%`}</span><b className={(villa?x.variance:delta)<0?'danger-text':'good-text'}>{(villa?x.variance:delta)>0?'+':''}{villa?villaProgressPct(x.variance):`${delta}%`}</b></div></Link>})}</div><DashboardExecutiveInsight
          summary={worstProject?(worstProject.variance<0?`${worstProject.p.code} ต่ำกว่าแผนมากที่สุด ${Math.round(-worstProject.variance*100)}%`:'Site / Plot ที่มีข้อมูลไม่ต่ำกว่าแผน'):'ยังไม่มีข้อมูล Schedule สำหรับเปรียบเทียบ'}
          action={Boolean(worstProject&&worstProject.variance<0)?'ติดตามสาเหตุและแผนเร่งงาน':''}
          tone={Boolean(worstProject&&worstProject.variance<0)?'danger':'info'}/></section>
        <section className="panel dashboard-module"><div className="module-title"><span>3</span><div><b>COMPLETION CURVE</b><small>สะสมจำนวนงานที่ควรจบ เทียบวันที่จบจริงที่บันทึก</small></div></div><CompletionCurve data={curveData} onOpen={()=>setCurveOpen(true)}/><div className="curve-legend"><span><i className="legend-plan"/>Planned completion</span><span><i className="legend-actual"/>Actual completion</span></div><p className="muted small">เลื่อนเมาส์บนกราฟเพื่อดู Plan / Actual เป็น % • คลิกกราฟเพื่อขยาย • กราฟนับตามจำนวน Task ไม่ใช่ Earned Value ตาม BOQ</p><DashboardExecutiveInsight
          summary={curveForCurrentMonth?`ปิดงานสะสม ${curveForCurrentMonth.actual}% เทียบแผน ${curveForCurrentMonth.plan}%`:'กราฟนี้อ้างอิงปี 2026'}
          action={curveForCurrentMonth&&curveForCurrentMonth.actual<curveForCurrentMonth.plan?'ติดตามงานที่เลยกำหนดปิด':''}
          tone={curveForCurrentMonth&&curveForCurrentMonth.actual<curveForCurrentMonth.plan?'danger':'info'}/></section>
      </div>

      <section className="panel dashboard-module" style={{marginBottom:18}}><div className="module-title"><span>4</span><div><b>WORK PROGRESS BY DISCIPLINE</b><small>{disciplineProject?`เฉพาะ ${projects.find(p=>p.id===disciplineProject)?.code||'Site ที่เลือก'}`:'ภาพรวมรวมทุก Site / Plot — เลือก Site เพื่อดูแยกหน้างาน'}</small></div><select value={disciplineProject} onChange={e=>setDisciplineProject(e.target.value)} style={{maxWidth:230,padding:'7px 9px',borderRadius:8,border:'1px solid rgba(255,255,255,.5)',background:'#fff',color:'var(--text)',fontSize:11}}><option value="">ทุก Site / Plot (รวม)</option>{projects.filter(p=>workTasks.some(t=>t.project_id===p.id)).map(p=><option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}</select></div><div className="discipline-list">{disciplineStats.map(x=>{const plan=clampPct(x.plan),actual=clampPct(x.actual),delta=Math.round((x.actual-x.plan)*100);return <Link href={`/schedule?q=${encodeURIComponent(x.category)}${disciplineProject?`&project=${encodeURIComponent(disciplineProject)}`:''}`} key={x.category} className="discipline-row"><div><b>{x.category}</b><small>{x.count} งาน • Delayed {x.delayed}</small></div><div className="discipline-bars"><span><i style={{width:`${plan}%`}}/></span><span className="actual"><i style={{width:`${actual}%`}}/></span></div><div><b>{actual}%</b><small className={delta<0?'danger-text':'good-text'}>Δ {delta>0?'+':''}{delta}%</small></div></Link>})}</div><div className="module-footnote"><span><i className="plan-key"/>Plan</span><span><i className="actual-key"/>Actual</span></div><DashboardExecutiveInsight
        summary={worstDiscipline?(worstDiscipline.actual<worstDiscipline.plan?`${worstDiscipline.category} ต่ำกว่าแผน ${Math.round((worstDiscipline.plan-worstDiscipline.actual)*100)}%`:'หมวดงานที่แสดงไม่ต่ำกว่าแผน'):'ยังไม่มีข้อมูลหมวดงาน'}
        action={worstDiscipline&&worstDiscipline.delayed>0?`มีงานล่าช้า ${worstDiscipline.delayed} งาน`:''}
        tone={worstDiscipline&&worstDiscipline.actual<worstDiscipline.plan?'warning':'info'}/></section>

      <section className="panel dashboard-module" id="site-performance" style={{marginBottom:18}}>
        <div className="module-title"><span>5</span><div><b>SITE PERFORMANCE — DELAYED / BLOCKER</b><small>วงนอก = Delayed ต่อจำนวนงาน • วงใน = Blocker ต่อจำนวนงาน</small></div></div>
        <div style={{padding:'12px 14px',display:'flex',gap:10,alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',borderBottom:'1px solid var(--line)'}}><div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}><label className="small" style={{fontWeight:800}}>ข้อมูล ณ วันที่</label><select value={snapshotDate} onChange={e=>setSnapshotDate(e.target.value)} style={{padding:'8px 10px',border:'1px solid var(--line)',borderRadius:9,background:'var(--surface)'}}><option value="">ข้อมูลล่าสุด</option>{snapshotDays.map(d=><option key={d.snapshot_date} value={d.snapshot_date}>{dateTH(d.snapshot_date)}</option>)}</select><select value={siteStatusFilter} onChange={e=>setSiteStatusFilter(e.target.value as SiteStatusFilter)} style={{padding:'8px 10px',border:'1px solid var(--line)',borderRadius:9,background:'var(--surface)'}}><option value="all">ทุกสถานะ Site</option><option value="ontrack">On Track</option><option value="atrisk">At Risk</option><option value="delayed">Delayed</option></select>{siteStatusFilter!=='all'&&<button type="button" className="button" style={{padding:'7px 10px',fontSize:11}} onClick={()=>setSiteStatusFilter('all')}>แสดงทุก Site</button>}</div><div className="small" style={{color:'var(--muted)',textAlign:'right'}}><b style={{color:'var(--text)'}}>Sync ล่าสุด:</b> {dateTimeTH(latestScheduleSyncAt)}{earliestSnapshotDate&&<><br/>ประวัติเลือกดูรายวันเริ่มเก็บ: {dateTH(earliestSnapshotDate)}</>}</div></div>
        {snapshotDate===today&&!snapshotLoading&&!snapshotError&&selectedSnapshotMissing.length>0&&<div role="alert" style={{padding:'10px 14px',background:'var(--amber-soft)',borderBottom:'1px solid var(--line)',fontSize:11}}>Snapshot วันที่เลือกมีจำนวน Task น้อยกว่า Schedule ปัจจุบัน: {selectedSnapshotMissing.map(x=>`${x.code} ขาด ${x.missing} งาน`).join(' • ')} — แสดงข้อมูล Snapshot ตามจริงโดยไม่เติมค่าคาดเดา</div>}
        {snapshotError?<div role="alert" style={{padding:14}}>โหลดข้อมูลวันที่เลือกไม่สำเร็จ <button type="button" onClick={()=>setSnapshotAttempt(v=>v+1)}>ลองใหม่</button></div>:snapshotLoading?<p className="muted" style={{padding:'14px'}}>กำลังโหลดข้อมูล ณ วันที่เลือก…</p>:<div style={{padding:14,display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(245px,1fr))',gap:10}}>{sitePerformanceFiltered.map(x=><Link href={`/projects/${x.p.id}`} key={x.p.id} style={{border:'1px solid var(--line)',borderRadius:13,padding:12,display:'grid',gridTemplateColumns:'92px 1fr',gap:12,alignItems:'center',background:'var(--surface-2)'}}><SiteAlertRings delayed={x.delayed} blockers={x.blockers} total={x.taskCount}/><div><div className="row between"><div><b style={{color:'var(--navy-2)'}}>{x.p.code}</b><small style={{display:'block',color:'var(--muted)',marginTop:2}}>{x.p.name}</small></div><StatusBadge value={siteStatusOf(x)==='ontrack'?'On Track':siteStatusOf(x)==='atrisk'?'At Risk':'Delayed'}/></div><div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:6,marginTop:10}}><div style={{background:'var(--amber-soft)',borderRadius:8,padding:'7px 8px'}}><small>Delayed</small><b style={{display:'block'}}>{x.delayed} งาน</b></div><div style={{background:'var(--red-soft)',borderRadius:8,padding:'7px 8px'}}><small>Blocker</small><b style={{display:'block'}}>{x.blockers} งาน</b></div></div><small style={{display:'block',marginTop:7,color:'var(--muted)'}}>ข้อมูล Sync: {dateTimeTH(x.syncedAt||latestScheduleSyncAt)}</small></div></Link>)}{!sitePerformanceFiltered.length&&<p className="muted">ไม่มี Site / Plot ในสถานะที่เลือกสำหรับวันที่นี้</p>}</div>}
        <DashboardExecutiveInsight
          summary={snapshotLoading||snapshotError?'ข้อมูล Snapshot ที่เลือกยังไม่พร้อม':riskProject&&riskProject.delayed>0?`${riskProject.p.code} มีงานล่าช้า ${riskProject.delayed} จาก ${riskProject.taskCount} งาน`:'ไม่พบงานล่าช้าใน Site ที่แสดง'}
          action={!snapshotLoading&&!snapshotError&&riskProject&&riskProject.blockers>0?`มี Blocker ${riskProject.blockers} งาน`:''}
          tone={!snapshotLoading&&!snapshotError&&riskProject&&riskProject.delayed>0?'danger':'info'}/>
      </section>

      <div className="dashboard-grid two-main">
        <section id="dashboard-site-operations" className="panel dashboard-module"><div className="module-title"><span>6</span><div><b>SITE OPERATIONS — EXECUTIVE DAILY</b><small>Daily Site Report ที่ไขว้กับ Schedule เพื่อให้เห็นงานหน้างาน กำลังคน ความเสี่ยง และ Next plan ในภาพเดียว</small></div><Link href="/reports">เปิด Site Operations →</Link></div>{latestSiteOperationsDate!==today&&<div role="alert" style={{padding:'10px 14px',background:'var(--amber-soft)',fontSize:11,borderBottom:'1px solid var(--line)'}}>ข้อมูล Site Operations ล่าสุด {latestSiteOperationsDate?dateTH(latestSiteOperationsDate):'ยังไม่มีข้อมูล'} ไม่ใช่ข้อมูลของวันนี้ — ยอดกำลังคนและรายการด้านล่างอ้างอิงวันที่ล่าสุดที่มีในฐานข้อมูล โปรดตรวจ Sync จาก Daily Site Report</div>}<div className="resource-kpis"><div><span>ข้อมูลหน้างานล่าสุด</span><b>{latestSiteOperations.length}</b><small>{latestSiteOperationsDate?dateTH(latestSiteOperationsDate):'ยังไม่มีข้อมูล'} • {latestSiteOpsProjectIds.length} Site / Plot</small></div><div><span>กำลังคนล่าสุด</span><b>{latestManpower}</b><small>คน ตามข้อมูล Site Operations ที่ใช้เป็น Actual ได้</small></div><div><span>Schedule Risk ของ Site ที่รายงาน</span><b>{latestSiteOpsRisk.delayed}</b><small>Delayed • {latestSiteOpsRisk.blockers} Blocker • ต้องทบทวน mapping {latestSiteOpsNeedsReview}</small></div></div><div className="resource-list">{latestSiteOperations.slice(0,8).map(row=>{const pids=siteOpsProjectIdsByEntry.get(row.id)||[];const codes=pids.map(id=>projects.find(p=>p.id===id)?.code).filter(Boolean);const risk=pids.reduce((acc,id)=>{const stat=projectStats.find(x=>x.p.id===id);if(stat){acc.delayed+=stat.delayed;acc.blockers+=stat.blockers}return acc},{delayed:0,blockers:0});return <div key={row.id}><div><b>{codes.length?codes.join(' / '):(row.area_raw||row.project_name_raw||'ยังไม่ map Site')}</b><small>{row.work_detail||'ไม่ระบุรายละเอียดงาน'} • {dateTH(row.work_date)}</small><small>Schedule: {risk.delayed} Delayed • {risk.blockers} Blocker{row.next_plan?` • Next: ${row.next_plan}`:''}</small></div><span>{Number(row.total_manpower)||0} คน • <Link href="/reports">เปิด →</Link></span></div>})}{!latestSiteOperations.length&&<p className="muted">ยังไม่มี Site Operations ที่ผ่าน Work Date validation สำหรับใช้เป็น Actual</p>}</div><DashboardExecutiveInsight
          summary={latestSiteOperationsDate!==today?`ข้อมูลหน้างานล่าสุด ${latestSiteOperationsDate?dateTH(latestSiteOperationsDate):'ยังไม่พร้อม'} ไม่ใช่ข้อมูลวันนี้`:latestSiteOperations.length?`กำลังคนล่าสุด ${latestManpower} คน`:'ยังไม่มีข้อมูลหน้างานที่ยืนยันวันรายงาน'}
          action={latestSiteOpsNeedsReview>0?`Mapping รอตรวจ ${latestSiteOpsNeedsReview} รายการ`:''}
          tone={latestSiteOperationsDate!==today||latestSiteOpsNeedsReview>0?'warning':'info'}/></section>
        <section className="panel dashboard-module" id="dashboard-purchasing"><div className="module-title"><span style={{fontSize:10}}>7A</span><div><b>PURCHASING FOLLOW-UP</b><small>งานค้างตามแถวข้อมูล Procurement ที่นำเข้าแล้ว • ยังไม่รวม PR Follow-up แยกไฟล์</small></div><Link href="/procurement?followup=1">เปิดรายการต้องตาม →</Link></div>
          <div style={{padding:'9px 14px',borderBottom:'1px solid var(--line)',fontSize:11,color:'var(--muted)'}}>
            <b style={{color:'var(--text)'}}>Materials Sync ล่าสุด:</b> {dateTimeTH(latestMaterialsSyncAt)} <span style={{marginLeft:10}}><b style={{color:'var(--text)'}}>แก้ไขข้อมูลจัดซื้อล่าสุด:</b> {dateTimeTH(latestProcurementUpdatedAt)}</span>
          </div>
          <div className="resource-kpis" style={{gridTemplateColumns:'repeat(2,1fr)'}}><div><span>รายการต้องติดตาม</span><b>{openProc.length}</b><small>แยกงานค้างจริงจากการปิดติดตาม</small></div><div><span>มีข้อมูลทั้งหมด</span><b>{proc.length}</b><small>รายการใน Procurement (ไม่ใช่จำนวน PR Follow-up)</small></div></div>
          <div style={{padding:'0 14px 9px',fontSize:11,color:'var(--muted)'}}>รอ PO/PL {procurementStages.pr||0} • มีเลข PO/PL และยังติดตาม {procurementStages.ordered||0} • ตรวจรับ/เอกสาร/ชำระ {procurementStages.verify||0} • ต้องตรวจสอบ {procurementStages.other||0}</div>
          <div style={{padding:'0 14px 9px',fontSize:11,color:'var(--muted)'}}>เอกสาร PR ติดตามแยก: <a href="https://docs.google.com/spreadsheets/d/1I8EdnL43kI-qBQfvgYxPyvJIETxrtYKj/edit" target="_blank" rel="noopener noreferrer">เปิด PR Follow-up Excel ↗</a> (ไม่รวมในยอด Supabase ข้างต้นจนกว่าจะจับคู่และนำเข้าผ่านระบบเดิม)</div>
          <div className="resource-list">{openProc.slice(0,8).map(x=>{
            const ids=procurementProjectIdsByItem.get(x.id)||[]
            const codes=ids.map(id=>projects.find(p=>p.id===id)?.code).filter(Boolean)
            return <div key={x.id}><div><b>{x.item_name}</b><small>{codes.join(' / ')||'ยังไม่ผูก Plot'} • {x.vendor||'ยังไม่ระบุผู้ขาย'}</small><small>{procurementStageLabels[procurementFollowUpStage(x)]} • {x.current_status||'ยังไม่ยืนยันสถานะ'}</small></div><span>{x.expected_delivery_text||'ยังไม่ยืนยันกำหนดส่ง'}</span></div>
          })}{!openProc.length&&<p className="muted">ไม่มีรายการจัดซื้อค้างในข้อมูลปัจจุบัน</p>}</div>
          <DashboardExecutiveInsight
            summary={`จัดซื้อค้างติดตาม ${openProc.length} รายการ`}
            action={procurementStages.pr>0?`รอ PO/PL ${procurementStages.pr} รายการ`:''}
            tone={openProc.length>0?'warning':'info'}/>
        </section>
      </div>

      <DashboardMaterialsStatus/>

      <section className="panel dashboard-module" id="management-followup" style={{marginBottom:18}}>
        <div className="module-title alert"><span>8</span><div><b>{followupTitle.toUpperCase()}</b><small>รายการที่ต้องตามต่อจาก Schedule</small></div><Link href="/schedule">ดู Schedule →</Link></div>
        <div style={{padding:'10px 14px',display:'flex',gap:10,alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',borderBottom:'1px solid var(--line)'}}><div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}><label className="small" style={{fontWeight:800}}>Plot</label><select value={followupProject} onChange={e=>setFollowupProject(e.target.value)} style={{padding:'8px 10px',border:'1px solid var(--line)',borderRadius:9,background:'var(--surface)'}}><option value="">ทุก Site / Plot</option>{projects.filter(p=>workTasks.some(t=>t.project_id===p.id)).map(p=><option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}</select></div><div className="small" style={{color:'var(--muted)'}}><b style={{color:'var(--text)'}}>อัปเดตข้อมูลล่าสุด:</b> {dateTimeTH(followupSyncAt)}</div></div>
        <div className="followup-tabs">{(['critical','delayed','blockers'] as FollowupView[]).map(view=><button type="button" key={view} onClick={()=>setFollowupView(view)} className={followupView===view?'active':''}>{view==='critical'?`ทั้งหมด ${followupProject?criticalTasks.filter(t=>t.project_id===followupProject).length:criticalTasks.length}`:view==='delayed'?`ล่าช้า ${followupProject?delayedTasks.filter(t=>t.project_id===followupProject).length:delayedTotal}`:`ติดอุปสรรค ${followupProject?blockerTasks.filter(t=>t.project_id===followupProject).length:blockersTotal}`}</button>)}</div>
        <div className="alert-list">{followupTasks.slice(0,15).map(t=><div key={t.id} className="alert-row"><span className={(t.delay_days||0)>0?'alert-icon bad':'alert-icon warn'}>!</span><div><b>{t.task_name}</b><small>{projects.find(p=>p.id===t.project_id)?.code} • {t.area||'-'} • จบตามแผน {dateTH(t.planned_end)}</small>{t.blocker&&<p><strong>ปัญหา:</strong> {t.blocker}</p>}{t.next_action&&<p><strong>งานถัดไป:</strong> {t.next_action}</p>}</div><div className="right"><StatusBadge value={t.site_status}/><small className={(t.delay_days||0)>0?'danger-text':''}>{t.delay_days||0} วัน</small><Link href={`/projects/${t.project_id}?view=${followupLinkView}&task=${encodeURIComponent(t.id)}#task-${encodeURIComponent(t.id)}`} style={{fontSize:10,color:'var(--blue)',fontWeight:800}}>เปิดงาน →</Link></div></div>)}{!followupTasks.length&&<p className="muted">ไม่มีรายการในหมวดนี้</p>}</div>
        <DashboardExecutiveInsight
          summary={`ประเด็นติดตามจาก Schedule ${criticalTasks.length} งาน`}
          action={criticalTasks.length>0?'ตรวจผู้รับผิดชอบและกำหนดปิดในรายการด้านบน':''}
          tone={criticalTasks.length>0?'warning':'info'}/>
      </section>

      {curveOpen&&<div role="dialog" aria-modal="true" aria-label="Completion Curve ขนาดใหญ่" onClick={()=>setCurveOpen(false)} style={{position:'fixed',inset:0,zIndex:1000,background:'rgba(9,20,35,.72)',display:'grid',placeItems:'center',padding:24}}><div onClick={e=>e.stopPropagation()} style={{width:'min(1180px,96vw)',maxHeight:'92vh',overflow:'auto',background:'var(--surface)',borderRadius:18,boxShadow:'0 24px 80px rgba(0,0,0,.28)',padding:18}}><div className="row between" style={{marginBottom:8}}><div><b style={{fontSize:18,color:'var(--navy)'}}>Completion Curve — Plan vs Actual</b><small style={{display:'block',marginTop:4,color:'var(--muted)'}}>เลื่อนเมาส์บนแต่ละเดือนเพื่อดูค่า %</small></div><button type="button" className="button" onClick={()=>setCurveOpen(false)}>ปิด ✕</button></div><CompletionCurve data={curveData} large/><div className="curve-legend"><span><i className="legend-plan"/>Planned completion</span><span><i className="legend-actual"/>Actual completion</span></div></div></div>}
    </>}
  </AppShell>
}

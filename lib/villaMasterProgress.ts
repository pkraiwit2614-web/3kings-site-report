// Display-only parity with the Villa Progress Excel dashboard (SUMPRODUCT / SUM).
// Only these four Plot masters have the verified duration-weighted contract.
export function isVillaMasterPlot(code: string | null | undefined): boolean {
  return /^(AV-P6|AV-P7|AV-P8|AV-P9)$/.test(code || '')
}

type ProgressRow = {
  planned_duration_days?: number | null;
  imported_plan_progress?: number | null;
  actual_progress: number | null;
}

export function villaMasterProgress(rows: readonly ProgressRow[]) {
  let weight = 0, actual = 0, plan = 0
  for (const row of rows) {
    const days = Number(row.planned_duration_days)
    if (!Number.isFinite(days) || days <= 0) continue
    weight += days
    // Excel SUMPRODUCT treats blank numeric cells as zero; no source values are changed.
    actual += days * (Number(row.actual_progress) || 0)
    plan += days * (Number(row.imported_plan_progress) || 0)
  }
  return weight > 0 ? { actual: actual / weight, plan: plan / weight } : null
}

export function villaProgressPct(value: number): string {
  return Number.isFinite(value) ? (value * 100).toFixed(2) + '%' : '—'
}

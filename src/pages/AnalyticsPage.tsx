import { lazy, Suspense } from 'react'
import { BarChart3, Compass, FileBarChart2, Users } from 'lucide-react'
import { useUIStore } from '../store/useUIStore'
import OverviewTab from './analytics/OverviewTab'
import type { AnalyticsTab } from '../types'

const InsightsTab = lazy(() => import('./analytics/InsightsTab'))
const WeeklyReportTab = lazy(() => import('./analytics/WeeklyReportTab'))
const ClientReportTab = lazy(() => import('./analytics/ClientReportTab'))

const TABS: { id: AnalyticsTab; label: string; icon: typeof BarChart3 }[] = [
  { id: 'overview', label: '总览统计', icon: BarChart3 },
  { id: 'insights', label: '效率洞察', icon: Compass },
  { id: 'weekly', label: '周报生成', icon: FileBarChart2 },
  { id: 'client', label: '客户工时', icon: Users },
]

export default function AnalyticsPage() {
  const route = useUIStore((s) => s.route)
  const setAnalyticsTab = useUIStore((s) => s.setAnalyticsTab)

  const activeTab: AnalyticsTab = route.type === 'analytics' && route.tab ? route.tab : 'overview'
  const initialClientProject = route.type === 'analytics' ? route.clientProjectId ?? 'all' : 'all'

  return (
    <div className="page-container">
      <div className="analytics-top-bar">
        <div className="segmented" role="tablist" aria-label="分析视图">
          {TABS.map((t) => {
            const Icon = t.icon
            return (
              <button
                key={t.id}
                role="tab"
                aria-selected={activeTab === t.id}
                className={activeTab === t.id ? 'active' : ''}
                onClick={() => setAnalyticsTab(t.id)}
              >
                <Icon size={14} />{t.label}
              </button>
            )
          })}
        </div>
      </div>

      <Suspense fallback={null}>
        {activeTab === 'overview' && <OverviewTab />}
        {activeTab === 'insights' && <InsightsTab />}
        {activeTab === 'weekly' && <WeeklyReportTab />}
        {activeTab === 'client' && <ClientReportTab initialProjectId={initialClientProject} />}
      </Suspense>
    </div>
  )
}

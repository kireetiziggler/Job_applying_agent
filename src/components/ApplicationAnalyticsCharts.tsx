import React, { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3, TrendingUp, PieChart as PieChartIcon, Zap } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import {
  computeApplicationAnalytics,
  type AnalyticsModeFilter,
  type AnalyticsRangeDays,
} from '../lib/analyticsMetrics.ts';

const RANGE_OPTIONS: Array<{ value: AnalyticsRangeDays; label: string }> = [
  { value: 7, label: '7D' },
  { value: 14, label: '14D' },
  { value: 30, label: '30D' },
];

const MODE_OPTIONS: Array<{ value: AnalyticsModeFilter; label: string }> = [
  { value: 'all', label: 'All Modes' },
  { value: 'authorized_auto', label: 'Authorized Auto' },
  { value: 'manual_handoff', label: 'Manual Handoff' },
];

interface ChartTooltipProps {
  active?: boolean;
  label?: string;
  payload?: Array<{
    name?: string;
    value?: number | string | null;
    color?: string;
    dataKey?: string;
  }>;
  suffix?: string;
}

function CustomChartTooltip({ active, label, payload, suffix = '' }: ChartTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 shadow-sm text-xs space-y-1">
      {label && <div className="font-semibold text-slate-900 dark:text-slate-100">{label}</div>}
      {payload.map((entry, idx) => (
        <div key={`${entry.dataKey || entry.name || idx}`} className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: entry.color || '#2563EB' }}
            />
            {entry.name}
          </span>
          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
            {entry.value === null || entry.value === undefined ? '—' : `${entry.value}${suffix}`}
          </span>
        </div>
      ))}
    </div>
  );
}

export function ApplicationAnalyticsCharts() {
  const {
    applications,
    dataLoading,
    theme,
    isRunningWorker,
    handleRunNow,
    setActiveScreen,
  } = useApp();

  const [rangeDays, setRangeDays] = useState<AnalyticsRangeDays>(14);
  const [modeFilter, setModeFilter] = useState<AnalyticsModeFilter>('all');

  const analytics = useMemo(
    () => computeApplicationAnalytics(applications, { rangeDays, modeFilter }),
    [applications, modeFilter, rangeDays]
  );

  const nonZeroSlices = useMemo(
    () => analytics.statusDistribution.filter((s) => s.count > 0),
    [analytics.statusDistribution]
  );

  const isDark = theme === 'dark';
  const gridStroke = isDark ? '#1E293B' : '#E2E8F0';
  const axisTickColor = isDark ? '#94A3B8' : '#64748B';

  if (dataLoading) {
    return (
      <section className="grid lg:grid-cols-12 gap-6" aria-label="Loading application analytics">
        <div className="lg:col-span-7 h-80 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl animate-pulse" />
        <div className="lg:col-span-5 h-80 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl animate-pulse" />
      </section>
    );
  }

  return (
    <section className="space-y-4" aria-labelledby="analytics-heading">
      {/* Header & Interactive Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 id="analytics-heading" className="font-display text-lg font-semibold tracking-tight">
            Application Performance Analytics
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Live daily submission trends, delivery success rate, and status breakdown across your pipeline
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Submission Mode Filter */}
          <div
            role="group"
            aria-label="Filter by submission mode"
            className="inline-flex items-center border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-0.5 text-xs"
          >
            {MODE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setModeFilter(opt.value)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  modeFilter === opt.value
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Date Range Filter */}
          <div
            role="group"
            aria-label="Select time window"
            className="inline-flex items-center border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-0.5 text-xs font-mono"
          >
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setRangeDays(opt.value)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                  rangeDays === opt.value
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {applications.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-3">
          <BarChart3 className="w-8 h-8 text-slate-400 mx-auto" />
          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            No application analytics yet
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
            Daily submission trends, application success rate, and status distribution charts populate automatically once your first application pack is prepared or submitted.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={handleRunNow}
              disabled={isRunningWorker}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5" />
              Run First Discovery Cycle
            </button>
            <button
              type="button"
              onClick={() => setActiveScreen('job-discovery')}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
            >
              Browse Live Jobs
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Top Row: Daily Submission Trends (7 cols) + Status Distribution Donut (5 cols) */}
          <div className="grid lg:grid-cols-12 gap-6">
            {/* Daily Submission Trends Bar Chart */}
            <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between">
              <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    <h3 className="font-display text-sm font-semibold">
                      Daily Submission Trends ({rangeDays} Days)
                    </h3>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Daily submitted, pending review, and failed applications
                  </p>
                </div>
                <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-green-600" />
                    Submitted
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-amber-600" />
                    Pending
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-red-600" />
                    Failed
                  </span>
                </div>
              </div>

              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={analytics.dailySeries}
                    margin={{ top: 8, right: 8, left: -20, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={gridStroke} />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 11, fill: axisTickColor }}
                      tickLine={false}
                      axisLine={{ stroke: gridStroke }}
                      minTickGap={16}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 11, fill: axisTickColor }}
                      tickLine={false}
                      axisLine={false}
                    />
                    <Tooltip
                      content={<CustomChartTooltip />}
                      cursor={{ fill: isDark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(15, 23, 42, 0.04)' }}
                    />
                    <Bar dataKey="submitted" name="Submitted" stackId="daily" fill="#16A34A" radius={[0, 0, 0, 0]} maxBarSize={28} />
                    <Bar dataKey="pending" name="Pending" stackId="daily" fill="#D97706" radius={[0, 0, 0, 0]} maxBarSize={28} />
                    <Bar dataKey="failed" name="Failed" stackId="daily" fill="#DC2626" radius={[4, 4, 0, 0]} maxBarSize={28} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Status Distribution Donut Chart + Tabular Breakdown */}
            <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between">
              <div className="mb-3">
                <div className="flex items-center gap-2">
                  <PieChartIcon className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  <h3 className="font-display text-sm font-semibold">Status Distribution</h3>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Current breakdown across submitted, pending, failed, and closed applications
                </p>
              </div>

              {analytics.totalApplications === 0 ? (
                <div className="h-52 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
                  No applications match the selected submission mode filter.
                </div>
              ) : (
                <div className="grid sm:grid-cols-12 gap-4 items-center">
                  <div className="sm:col-span-6 h-52 relative">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={nonZeroSlices}
                          dataKey="count"
                          nameKey="label"
                          cx="50%"
                          cy="50%"
                          innerRadius={52}
                          outerRadius={78}
                          paddingAngle={nonZeroSlices.length > 1 ? 2 : 0}
                          strokeWidth={0}
                        >
                          {nonZeroSlices.map((entry) => (
                            <Cell key={entry.key} fill={entry.color} />
                          ))}
                        </Pie>
                        <Tooltip content={<CustomChartTooltip />} />
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                      <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">
                        {analytics.totalApplications}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        Total
                      </span>
                    </div>
                  </div>

                  <div className="sm:col-span-6 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {analytics.statusDistribution.map((slice) => (
                      <div key={slice.key} className="py-2 flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: slice.color }}
                          />
                          <span className="truncate">{slice.label}</span>
                        </span>
                        <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100 font-semibold whitespace-nowrap shrink-0">
                          {slice.count}{' '}
                          <span className="text-slate-400 font-normal">({slice.percentage}%)</span>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Bottom Row: Application Success Rate Trend */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <h3 className="font-display text-sm font-semibold">
                    Application Success Rate Trend
                  </h3>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Cumulative submission delivery rate (submitted vs. attempted submissions) over the last {rangeDays} days
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-6 text-xs">
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Submission Success Rate</div>
                  <div className="font-mono text-lg font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                    {analytics.submissionSuccessRate !== null ? `${analytics.submissionSuccessRate}%` : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Interview Conversion</div>
                  <div className="font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
                    {analytics.interviewConversionRate !== null ? `${analytics.interviewConversionRate}%` : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Avg. Match Score</div>
                  <div className="font-mono text-lg font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                    {analytics.averageMatchScore !== null ? `${analytics.averageMatchScore}%` : '—'}
                  </div>
                </div>
              </div>
            </div>

            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={analytics.dailySeries}
                  margin={{ top: 10, right: 12, left: -16, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="successRateGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#16A34A" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#16A34A" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={gridStroke} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: axisTickColor }}
                    tickLine={false}
                    axisLine={{ stroke: gridStroke }}
                    minTickGap={16}
                  />
                  <YAxis
                    domain={[0, 100]}
                    tickFormatter={(v) => `${v}%`}
                    tick={{ fontSize: 11, fill: axisTickColor }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip content={<CustomChartTooltip suffix="%" />} />
                  {analytics.submissionSuccessRate !== null && (
                    <ReferenceLine
                      y={analytics.submissionSuccessRate}
                      stroke={isDark ? '#475569' : '#94A3B8'}
                      strokeDasharray="4 4"
                    />
                  )}
                  <Area
                    type="monotone"
                    dataKey="cumulativeSuccessRate"
                    name="Cumulative Success Rate"
                    stroke="#16A34A"
                    strokeWidth={2}
                    fill="url(#successRateGradient)"
                    connectNulls
                    dot={{ r: 3, fill: '#16A34A', strokeWidth: 0 }}
                    activeDot={{ r: 5, fill: '#16A34A' }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

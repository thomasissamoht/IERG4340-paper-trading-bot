'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { Activity, BarChart3, BriefcaseBusiness, CircleDot, Search, SlidersHorizontal } from 'lucide-react';
import MarketOverviewPanel from './MarketOverviewPanel';
import { startPolling } from '@/lib/polling';

const Loading = () => <div className="card animate-pulse text-slate-300">Loading panel...</div>;
const TickerResearchPanel = dynamic(() => import('./TickerResearchPanel'), { loading: Loading });
const WhaleFlowPanel = dynamic(() => import('./WhaleFlowPanel'), { loading: Loading });
const OptionsStrategyLab = dynamic(() => import('./OptionsStrategyLab'), { loading: Loading });
const LeapsPortfolio = dynamic(() => import('./LeapsPortfolio'), { loading: Loading });
const FootballJournal = dynamic(() => import('./FootballJournal'), { loading: Loading });
const FootballInsights = dynamic(() => import('./FootballInsights'), { loading: Loading });
const HkjcSummaryPanel = dynamic(() => import('./HkjcSummary'), { loading: Loading });
const NavGoal = dynamic(() => import('./NavGoal'), { loading: Loading });

const tabs = [
  { id: 'market', label: 'Market', icon: BarChart3 },
  { id: 'research', label: 'Research', icon: Search },
  { id: 'options', label: 'Options Lab', icon: SlidersHorizontal },
  { id: 'leaps', label: 'LEAPS', icon: BriefcaseBusiness },
  { id: 'football', label: 'Football', icon: CircleDot },
  { id: 'whale-flow', label: 'Whale Activity', icon: Activity },
] as const;

export default function ResearchWorkspace() {
  const [activeTab, setActiveTab] = useState<(typeof tabs)[number]['id']>('market');
  const [isTuesday, setIsTuesday] = useState(false);

  useEffect(() => startPolling(() => setIsTuesday(new Date().getDay() === 2), 60000), []);

  return (
    <main className="min-h-screen">
      <header className="border-b border-slate-700/70 bg-slate-950/60">
        <div className="app-shell py-4">
          <h1 className="text-xl font-bold tracking-tight text-slate-100">Market Research</h1>
          <p className="text-xs text-slate-400">Market overview and ticker research</p>
        </div>
      </header>
      <div className="app-shell py-5 md:py-6">
        <nav aria-label="Research workspace" className="mb-6 rounded-2xl border border-slate-700/70 bg-slate-900/30 p-2">
          <div className="scroll-row md:flex md:flex-wrap md:gap-2">
            {tabs.map(({ id, label, icon: Icon }) => (
              <button key={id} onClick={() => setActiveTab(id)} aria-current={activeTab === id ? 'page' : undefined} className={`tab-pill ${activeTab === id ? 'tab-pill-active' : ''}`}>
                <span className="inline-flex items-center gap-2"><Icon size={15} /> {label}</span>
              </button>
            ))}
          </div>
        </nav>
        {isTuesday && <aside className="card mb-4 text-sm text-amber-200" role="status">
          Tuesday reminder: export your HKJC betting history to the local statement folder. This reminder only appears while the app is open, using your device time.
        </aside>}
        {activeTab === 'market' && <div className="space-y-4"><NavGoal /><MarketOverviewPanel /><HkjcSummaryPanel /><FootballInsights /></div>}
        {activeTab === 'research' && <TickerResearchPanel />}
        {activeTab === 'options' && <OptionsStrategyLab />}
        {activeTab === 'leaps' && <LeapsPortfolio />}
        {activeTab === 'football' && <div className="space-y-4">
          <HkjcSummaryPanel />
          <FootballInsights />
          <details>
            <summary className="cursor-pointer text-sm text-slate-300">Optional manual journal</summary>
            <div className="mt-4"><FootballJournal /></div>
          </details>
        </div>}
        {activeTab === 'whale-flow' && <WhaleFlowPanel />}
      </div>
    </main>
  );
}

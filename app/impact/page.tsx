'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ImpactView } from '@/components/ImpactView';
import { nowIST } from '@/lib/core/dates';
import { getBrowserDb } from '@/lib/db/schema';
import {
  computeImpactMetrics,
  disableDemoImpactData,
  enableDemoImpactData,
  loadImpactSnapshot,
  type ImpactMetricsSummary,
} from '@/lib/metrics/events';

const EMPTY_METRICS: ImpactMetricsSummary = computeImpactMetrics([], {
  now: '2026-11-30T00:00:00+05:30',
  demoMode: false,
});

export default function ImpactPage() {
  const db = useMemo(() => getBrowserDb(), []);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(false);
  const [demoEnabled, setDemoEnabled] = useState(false);
  const [metrics, setMetrics] = useState<ImpactMetricsSummary>(EMPTY_METRICS);

  const refresh = useCallback(async () => {
    const snap = await loadImpactSnapshot(db, nowIST());
    setDemoEnabled(snap.demoMode);
    setMetrics(snap.metrics);
    setLoading(false);
  }, [db]);

  useEffect(() => {
    let active = true;
    void loadImpactSnapshot(db, nowIST()).then((snap) => {
      if (!active) return;
      setDemoEnabled(snap.demoMode);
      setMetrics(snap.metrics);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [db]);

  const handleToggleDemo = useCallback(async () => {
    if (toggling) return;
    setToggling(true);
    try {
      const now = nowIST();
      if (demoEnabled) {
        await disableDemoImpactData(db, now);
      } else {
        await enableDemoImpactData(db, now);
      }
      await refresh();
    } finally {
      setToggling(false);
    }
  }, [db, demoEnabled, refresh, toggling]);

  return (
    <ImpactView
      metrics={metrics}
      demoEnabled={demoEnabled}
      loading={loading}
      toggling={toggling}
      onToggleDemo={() => void handleToggleDemo()}
    />
  );
}

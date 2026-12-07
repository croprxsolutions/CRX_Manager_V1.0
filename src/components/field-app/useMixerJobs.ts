import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '../ui/Toast';
import {
  loadMixableJobs, loadMixerNames, loadProducts, loadRigs, loadWarehouses, mixerErrorMessage, type Choice, type MixableJob,
} from './mixerTabletApi';

export interface MixerChoices { rigs: Choice[]; warehouses: Choice[]; products: Choice[]; mixerNames: string[] }

/** The jobs the caller may mix, the pick lists, and the ticked jobs, reloaded by refresh(). */
export function useMixerJobs() {
  const { toast } = useToast();
  const [jobs, setJobs] = useState<MixableJob[]>([]);
  const [choices, setChoices] = useState<MixerChoices | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Only the newest refresh may write, so a slow earlier reply never puts back old job data (Luna r4 MED).
  const refreshSeq = useRef(0);

  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;
    setLoading(true);
    setLoadFailed(false);
    try {
      const [mixable, rigs, warehouses, products, mixerNames] = await Promise.all([
        loadMixableJobs(), loadRigs(), loadWarehouses(), loadProducts(), loadMixerNames(),
      ]);
      if (seq !== refreshSeq.current) return;
      setJobs(mixable);
      setChoices({ rigs, warehouses, products, mixerNames });
      setSelected((current) => new Set([...current].filter((id) => mixable.some((job) => job.job_id === id))));
    } catch (error) {
      if (seq !== refreshSeq.current) return;
      setLoadFailed(true);
      toast('error', mixerErrorMessage(error, 'Could not load the jobs to mix. Try again.'));
    } finally {
      if (seq === refreshSeq.current) setLoading(false);
    }
  }, [toast]);

  useEffect(() => { void refresh(); }, [refresh]);

  return { jobs, choices, loading, loadFailed, selected, setSelected, refresh };
}

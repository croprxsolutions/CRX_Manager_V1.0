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
  const jobsSeq = useRef(0);
  // How many reads of the open jobs have started. What was read beside an earlier list is due again, whatever comes of this read.
  const [jobsRead, setJobsRead] = useState(0);

  /** Reads the open jobs, shows them and unticks any that closed. An older reply never replaces a newer one. */
  const readJobs = useCallback(async () => {
    const seq = ++jobsSeq.current;
    setJobsRead(seq);
    const open = await loadMixableJobs();
    if (seq === jobsSeq.current) {
      setJobs(open);
      setSelected((current) => new Set([...current].filter((id) => open.some((job) => job.job_id === id))));
    }
    return open;
  }, []);

  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;
    setLoading(true);
    setLoadFailed(false);
    try {
      const [, rigs, warehouses, products, mixerNames] = await Promise.all([
        readJobs(), loadRigs(), loadWarehouses(), loadProducts(), loadMixerNames(),
      ]);
      if (seq !== refreshSeq.current) return;
      setChoices({ rigs, warehouses, products, mixerNames });
    } catch (error) {
      if (seq !== refreshSeq.current) return;
      setLoadFailed(true);
      toast('error', mixerErrorMessage(error, 'Could not load the jobs to mix. Try again.'));
    } finally {
      if (seq === refreshSeq.current) setLoading(false);
    }
  }, [readJobs, toast]);

  useEffect(() => { void refresh(); }, [refresh]);

  return { jobs, jobsRead, choices, loading, loadFailed, selected, setSelected, refresh, readJobs };
}

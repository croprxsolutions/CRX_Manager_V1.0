import { useEffect, useState } from 'react';
import { loadApplicationServiceRig, type ServiceRigRead } from '../lib/vehicleCarrierDefaults';

export interface ServiceRig {
  /** 'none': no service to look up. 'failed' is never the same as a service with no rig. */
  status: 'none' | 'loading' | 'failed' | 'ready';
  rigId: string | null;
  retry: () => void;
}

/** Looks up the rig linked to one application service. A reply for an earlier service or attempt is ignored. */
export function useServiceRig(serviceId: string | null): ServiceRig {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ key: string; read: ServiceRigRead } | null>(null);
  const key = serviceId ? `${serviceId}:${attempt}` : null;

  useEffect(() => {
    if (!serviceId || !key) return;
    let current = true;
    void loadApplicationServiceRig(serviceId).then((read) => {
      if (current) setAnswer({ key, read });
    });
    return () => { current = false; };
  }, [serviceId, key]);

  const retry = () => setAttempt((n) => n + 1);
  if (!key) return { status: 'none', rigId: null, retry };
  if (answer?.key !== key) return { status: 'loading', rigId: null, retry };
  if (!answer.read.available) return { status: 'failed', rigId: null, retry };
  return { status: 'ready', rigId: answer.read.rigId, retry };
}

import { useEffect, useState } from 'react';
import { loadApplicationServiceRig, type ServiceRigRead } from '../lib/vehicleCarrierDefaults';

export interface ServiceRig {
  /** 'none': no service to look up. 'failed' is never the same as a service with no rig. */
  status: 'none' | 'loading' | 'failed' | 'ready';
  rig: { id: string; name: string } | null;
  /** Starts a new lookup: for each new choice on the form, and for Try again. */
  ask: () => void;
}

/** Looks up the rig linked to one application service. An answer counts only for the request that asked for it. */
export function useServiceRig(serviceId: string | null): ServiceRig {
  const [request, setRequest] = useState(0);
  const [answer, setAnswer] = useState<{ key: string; read: ServiceRigRead } | null>(null);
  const key = serviceId ? `${serviceId}:${request}` : null;

  useEffect(() => {
    if (!serviceId || !key) return;
    let current = true;
    void loadApplicationServiceRig(serviceId).then((read) => {
      if (current) setAnswer({ key, read });
    });
    return () => { current = false; };
  }, [serviceId, key]);

  const ask = () => setRequest((n) => n + 1);
  if (!key) return { status: 'none', rig: null, ask };
  if (answer?.key !== key) return { status: 'loading', rig: null, ask };
  if (!answer.read.available) return { status: 'failed', rig: null, ask };
  return { status: 'ready', rig: answer.read.rig, ask };
}

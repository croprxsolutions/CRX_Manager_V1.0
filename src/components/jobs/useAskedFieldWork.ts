import { useContext, useRef } from 'react';
import { OtherRepWarningContext } from '../../hooks/useOtherRepWarning';
import type { Send, useFieldWork } from './useFieldWork';

/** Changes asked about when their own confirmation is opened, before it reads the job again. */
type AskedEarly = 'close_field_job' | 'finish_field_job_correction';
const ASKED_EARLY = new Set<string>(['close_field_job', 'finish_field_job_correction'] satisfies AskedEarly[]);

/**
 * Asks "This is Rep A's job" before a write of the job page's panels, with the page's own answer: once between them all.
 * It resolves once the write may start. After "Go back" it never does, so the form that sent the write stays as typed.
 * `attempt` names the write, so that sending it again is never stopped to ask.
 */
export function useAskOtherRep(goneBack?: () => void) {
  const warning = useContext(OtherRepWarningContext);
  const allowed = (attempt: string) => new Promise<void>((resolve) => {
    if (warning) warning.ask(resolve, attempt, goneBack);
    else resolve();
  });
  return { allowed, asking: warning?.asking ?? false };
}

/** Field work review with that question asked before the first change of a visit, open or closed job alike. */
export function useAskedFieldWork(panel: ReturnType<typeof useFieldWork>) {
  // Each opening of Close or Finish is its own attempt: only a retry from that same confirmation is never stopped to ask.
  const openings = useRef(0);
  // Close holds the buttons while it checks the job again: Go back gives them back.
  const { allowed, asking } = useAskOtherRep(() => panel.setBusy(false));
  /** For a change that reads the job again right before it is sent: asked here, that reading is not old by the time it goes. */
  const askFirst = (rpc: AskedEarly) => {
    openings.current += 1;
    return allowed(`${rpc}:${openings.current}`);
  };
  const send: Send = async (rpc, call, scope, done) => {
    await allowed(ASKED_EARLY.has(rpc) ? `${rpc}:${openings.current}` : JSON.stringify(scope));
    return panel.send(rpc, call, scope, done);
  };
  // Busy while the question is up, so Escape closes only the question and not the form under it.
  return { ...panel, askFirst, send, busy: panel.busy || asking, usageBusy: panel.usageBusy || asking };
}

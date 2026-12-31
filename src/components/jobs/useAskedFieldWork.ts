import { useContext, useRef } from 'react';
import { OtherRepWarningContext } from '../../hooks/useOtherRepWarning';
import type { Send, useFieldWork } from './useFieldWork';

/** Changes asked about when their own confirmation is opened, before it reads the job again. */
type AskedEarly = 'close_field_job' | 'finish_field_job_correction';
const ASKED_EARLY = new Set<string>(['close_field_job', 'finish_field_job_correction'] satisfies AskedEarly[]);

/**
 * Field work review with "This is Rep A's job" asked before the first change of a visit, open or closed job alike. It
 * shares the job page's answer, so the page and this panel ask once between them. After "Go back" a write never starts
 * and its promise stays open, so the form that sent it stays as typed.
 */
export function useAskedFieldWork(panel: ReturnType<typeof useFieldWork>) {
  const warning = useContext(OtherRepWarningContext);
  // Each opening of Close or Finish is its own attempt: only a retry from that same confirmation is never stopped to ask.
  const openings = useRef(0);
  const allowed = (attempt: string) => new Promise<void>((resolve) => {
    // Close holds the buttons while it checks the job again: Go back gives them back.
    if (warning) warning.ask(resolve, attempt, () => panel.setBusy(false));
    else resolve();
  });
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
  return { ...panel, askFirst, send, busy: panel.busy || (warning?.asking ?? false) };
}

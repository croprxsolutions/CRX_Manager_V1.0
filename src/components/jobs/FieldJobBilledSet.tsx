// A billed tank-stock job: its invoices, who can post them, who is no longer billed, what changed since, and Send back.
import { useHasPage } from '../../hooks/useHasPage';
import Badge from '../ui/Badge';
import Button from '../ui/Button';
import DataTable, { type Column } from '../ui/DataTable';
import { useToast } from '../ui/Toast';
import { formatCents } from '../../lib/money';
import { invoiceStatusBadge } from '../../lib/statusLabel';
import type { FieldJobInvoicesView, JobStatus } from '../../types';
import { postBlockedText, sendBackBlockedText, sendFieldJobInvoicesBack } from './fieldJobBillingModel';
import FieldJobUsageChange from './FieldJobUsageChange';
import FieldJobWriteDialog from './FieldJobWriteDialog';
import { when } from './fieldJobUsageModel';
import type { Names } from './fieldWorkReviewModel';
import PageLink from './PageLink';
import { UnsavedJobEdits } from './ReloadJob';
import { isProblem, type SendBilling } from './useFieldJobBilling';
import { useWriteDialog, type DialogHost } from './useWriteDialog';

type BilledSet = Extract<FieldJobInvoicesView['set'], { hidden: false }>;
type SetInvoice = BilledSet['invoices'][number];
type EarlierSet = FieldJobInvoicesView['earlier_sets'][number];
type NotBilled = BilledSet['not_billed'];

function Status({ status }: { status: string }) {
  const badge = invoiceStatusBadge(status);
  return <Badge variant={status === 'deleted' ? 'error' : badge.variant}>{badge.label}</Badge>;
}

function InvoiceLink({ invoice }: { invoice: SetInvoice }) {
  const number = <span className="font-medium text-nav-dark">{invoice.invoice_number}</span>;
  return invoice.status === 'deleted' ? number : <PageLink to={`/field-invoices/${invoice.invoice_id}`} otherwise={number}>{invoice.invoice_number}</PageLink>;
}

const edited = (invoice: SetInvoice) => invoice.edited && <Badge variant="warning" normalCase>Invoice edited</Badge>;

const COLUMNS: Column<SetInvoice>[] = [
  { key: 'invoice_number', header: 'Invoice', render: (i) => <InvoiceLink invoice={i} /> },
  { key: 'name', header: 'Payer', render: (i) => i.name },
  { key: 'status', header: 'Status', render: (i) => <span className="flex flex-wrap gap-1"><Status status={i.status} />{edited(i)}</span> },
  { key: 'under_name', header: 'Under', render: (i) => i.under_name ?? '' },
  { key: 'total_cents', header: 'Total', className: 'text-right whitespace-nowrap tabular-nums', render: (i) => formatCents(i.total_cents) },
];

/** Payers whose invoice was voided or deleted since, with its last amount. */
function NoLongerBilled({ gone }: { gone: NotBilled }) {
  if (gone.length === 0) return null;
  return (
    <ul className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-nav-dark">
      {gone.map((p) => <li key={p.invoice_id}>{p.name} is no longer billed {formatCents(p.billed_cents)}: that invoice was {p.status}.</li>)}
    </ul>
  );
}

function Earlier({ sets }: { sets: EarlierSet[] }) {
  if (sets.length === 0) return null;
  return (
    <div className="space-y-2">
      <h5 className="text-sm font-medium text-nav-dark">Billed before ({sets.length})</h5>
      <ul className="space-y-2">
        {sets.map((set) => (
          <li key={set.invoice_group_id ?? set.billed_at} className="space-y-2 rounded-lg border border-gray-200 p-3 text-sm text-nav-dark">
            <p><span className="font-medium">{when(set.billed_at)}{set.billed_by_name ? `, ${set.billed_by_name}` : ''}</span>{set.hidden || set.total_cents === null ? '' : `: ${formatCents(set.total_cents)} on ${set.invoice_numbers.join(', ')}`}</p>
            {set.sent_back_at && <p>Sent back {when(set.sent_back_at)}{set.sent_back_by_name ? ` by ${set.sent_back_by_name}` : ''}: {set.sent_back_reason}</p>}
            <NoLongerBilled gone={set.not_billed} />
          </li>
        ))}
      </ul>
    </div>
  );
}

interface SetProps extends DialogHost { jobId: string; isAdmin: boolean; hasUnsavedEdits: boolean; waiting: boolean; send: SendBilling; onWritten: (jobId: string, status: JobStatus) => void }

function SendBack({ set, ...props }: SetProps & { set: BilledSet }) {
  const { jobId, isAdmin, hasUnsavedEdits, waiting, send, onWritten } = props;
  const { toast } = useToast();
  const shown = `${set.invoice_group_id}:${set.group_state}`;
  const dialog = useWriteDialog('return_field_job_invoices', shown, props);
  const live = set.invoices.filter((i) => i.live);
  if (set.send_back_blocked_by !== null) return <p className="text-sm text-nav-dark">{sendBackBlockedText(set.send_back_blocked_by)}</p>;

  const sendBack = async (reason: string | null) => {
    const answer = await send('return_field_job_invoices', [set.invoice_group_id, set.group_state, reason], async (key) => {
      const sent = await sendFieldJobInvoicesBack(jobId, set, reason ?? '', key);
      onWritten(jobId, 'completed');
      return sent;
    }, { typed: reason, of: shown });
    if (isProblem(answer)) return answer;
    // A request sent again can be answered long after it was done, so only a read says what the job is now.
    if (answer.job_status_now === 'invoiced') toast('info', 'These invoices were sent back, and the job has been billed again since.');
    else toast('success', answer.job_status_now === 'completed' ? 'Sent back. The job can be fixed and billed again.' : 'Sent back.');
    return null;
  };
  return (
    <div className="space-y-2">

      {hasUnsavedEdits && <UnsavedJobEdits />}
      <Button variant="secondary" className="min-h-11" disabled={waiting || hasUnsavedEdits} onClick={dialog.start}>Send back</Button>
      <FieldJobWriteDialog dialog={dialog} held={hasUnsavedEdits} title={`Send back ${live.length === 1 ? 'this invoice' : `these ${live.length} invoices`}?`}
        confirmLabel="Send back" waiting={waiting} reasonId="billing-send-back-reason" onConfirm={sendBack}>
        <p>{live.map((i) => i.invoice_number).join(', ')} {live.length === 1 ? 'is' : 'are'} cancelled, with the commissions not paid out yet. The job goes back to completed, so it can be fixed and billed again. No stock moves. {isAdmin
          ? 'Commissions already paid out stay paid, and the next bill writes new ones in full.' : 'A commission already paid stays paid.'}</p>
      </FieldJobWriteDialog>
    </div>
  );
}

function Posting({ set }: { set: BilledSet }) {
  const hasPage = useHasPage();
  // The same thing stops both: Send back says it for the two.
  if (set.post_blocked_by !== null && set.post_blocked_by === set.send_back_blocked_by) return null;
  const blocked = postBlockedText(set.post_blocked_by);
  const live = set.invoices.filter((i) => i.live).length;
  if (blocked) return <p className="text-sm text-nav-dark">{blocked}</p>;
  if (!set.can_post) return null;
  if (!hasPage('/field-invoices')) return <p className="text-sm text-nav-dark">They are posted from the Field Invoices page, which is turned off for you.</p>;
  return <p className="text-sm text-nav-dark">{live === 1 ? 'You can post it: open the invoice.' : `You can post them: open one, and posting it posts all ${live}.`}</p>;
}

export default function FieldJobBilledSet({ view, names, ...props }: SetProps & { view: FieldJobInvoicesView; names: Names }) {
  const { set } = view;
  return (
    <>
      {set?.hidden && (
        <p className="text-sm text-nav-dark">Billed {when(set.billed_at)}{set.billed_by_name ? ` by ${set.billed_by_name}` : ''}. Only an admin, or the rep these invoices are under, can see them.</p>
      )}
      {set && !set.hidden && (
        <div className="space-y-3">
          <p className="text-sm text-secondary">Billed {when(set.billed_at)}{set.billed_by_name ? ` by ${set.billed_by_name}` : ''}, {formatCents(set.billed_total_cents)} in all.</p>
          <DataTable data={set.invoices} columns={COLUMNS} mobileRow={(i) => (
            <div className="space-y-1 p-3 text-sm">
              <div className="flex items-center justify-between gap-3"><InvoiceLink invoice={i} /><span className="font-medium tabular-nums text-nav-dark">{formatCents(i.total_cents)}</span></div>
              <p className="text-nav-dark">{i.name}</p>
              <p className="flex flex-wrap items-center gap-2 text-secondary"><Status status={i.status} />{edited(i)}{i.under_name && `Under ${i.under_name}`}</p>
            </div>
          )} />
          {set.invoices.some((i) => i.edited) && <p className="text-sm text-nav-dark">An edited invoice no longer has the lines this job billed.</p>}
          <NoLongerBilled gone={set.not_billed} />
          <Posting set={set} />
          <FieldJobUsageChange usage={set.usage} names={names} />
          <SendBack {...props} set={set} />
        </div>
      )}
      <Earlier sets={view.earlier_sets} />
    </>
  );
}

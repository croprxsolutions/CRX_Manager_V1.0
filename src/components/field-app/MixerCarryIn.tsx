import { useEffect, useState, type ReactNode } from 'react';
import { useLatestRef } from '../../hooks/useLatestRef';
import Button from '../ui/Button';
import { estimateText } from './mixerLoadDraft';
import { carryInErrorMessage, isRigOutOfUse, loadRigCarryIn, type RigCarryIn } from './mixerTabletApi';

/** A read with no answer by then has failed, so the mixer is told and can try again. */
const NO_ANSWER_MS = 15_000;

interface MixerCarryInProps {
  rigId: string;
  /** Goes up each time the tablet starts to read its job list: the rig is then due to be read again. */
  turn: number;
  saving: boolean;
  /** The plan is on the form. */
  recipeRead: boolean;
  /** The database says this rig is not in use. */
  onRigOutOfUse: () => void;
}

type CarryInRead = { answer: RigCarryIn } | { problem: string };

/** The rig's answer, or a failure once no answer came in time. */
async function readInTime(rigId: string): Promise<RigCarryIn> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const noAnswer = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('No answer in time.')), NO_ANSWER_MS); });
  try {
    return await Promise.race([loadRigCarryIn(rigId), noAnswer]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What the picked rig carries in: read when it is picked, when somebody asks again, and each time the tablet starts to read its job list, whatever comes of
 * that read. Null until the newest read has its answer; an older one never stands in for it. Nothing is read while a tank is
 * being saved, because the answer could already count that tank: what is due is read after it.
 */
function useRigCarryIn({ rigId, turn, saving, onRigOutOfUse }: MixerCarryInProps) {
  const [tries, setTries] = useState(0);
  const [shown, setShown] = useState<{ due: string; read: CarryInRead } | null>(null);
  const outOfUse = useLatestRef(onRigOutOfUse);
  const due = `${rigId}:${turn}:${tries}`;
  const answered = shown?.due === due;

  useEffect(() => {
    if (saving || answered) return;
    setShown(null);
    if (!rigId) return;
    let newest = true;
    readInTime(rigId).then((answer) => {
      if (newest) setShown({ due, read: { answer } });
    }, (error: unknown) => {
      if (!newest) return;
      if (isRigOutOfUse(error)) outOfUse.current();
      else setShown({ due, read: { problem: carryInErrorMessage(error) } });
    });
    return () => { newest = false; };
  }, [rigId, due, saving, answered, outOfUse]);

  return { shown: answered ? shown.read : null, checkAgain: () => setTries((count) => count + 1) };
}

const NOTHING_TO_TAKE: Record<Exclude<RigCarryIn['reason'], 'CARRIED'>, { check: boolean; words: string }> = {
  NO_EARLIER_LOAD: { check: false, words: 'No earlier load is recorded for this rig. Check the tank before filling.' },
  NOTHING_CARRIED: { check: false, words: "No carry-in is recorded from this rig's last load." },
  NOT_RECORDED: { check: true, words: "The last load's leftover was never recorded. Check the tank before filling: Confirm will count 0 gallons carried in." },
  EARLIER_NOT_COUNTED: { check: true, words: "An earlier load's leftover is still recorded, but Confirm will not count it. Check the tank and ask the office." },
  ALREADY_TAKEN: { check: true, words: 'The last carry-in was already counted on another load. Check what is left in the tank before filling.' },
};

const BOX = { check: 'border border-amber-300 bg-amber-50 text-amber-800', info: 'bg-sky-50 text-sky-900' };

/** Says what Confirm will count as carried in on the picked rig. It never blocks Confirm and never suggests an amount. */
export default function MixerCarryIn(props: MixerCarryInProps) {
  const { shown, checkAgain } = useRigCarryIn(props);
  if (!props.rigId) return null;
  let box = BOX.info;
  let content: ReactNode;
  if (!shown) content = <p>Checking what this rig carries in…</p>;
  else if ('problem' in shown) {
    box = BOX.check;
    content = <p>{shown.problem}</p>;
  } else if (shown.answer.reason === 'CARRIED') content = <Carried answer={shown.answer} recipeRead={props.recipeRead} />;
  else {
    const { check, words } = NOTHING_TO_TAKE[shown.answer.reason];
    if (check) box = BOX.check;
    content = <p>{words}</p>;
  }
  // The button is always there, outside the words that are read out, so it keeps the keyboard's place while the rig is read again.
  return (
    <div className={`space-y-2 rounded-lg p-3 text-sm ${box}`}>
      <div role="status" className="space-y-2">{content}</div>
      <Button variant="secondary" size="lg" disabled={props.saving} onClick={checkAgain}>Check the rig again</Button>
    </div>
  );
}

function Carried({ answer, recipeRead }: { answer: RigCarryIn; recipeRead: boolean }) {
  return (
    <>
      <p className="font-semibold">Already in this rig: {answer.gallons} gal carried in from its last load.</p>
      {answer.products.length === 0 ? <p>No product is listed for it, so check the tank.</p> : (
        <>
          <p>Estimated from recorded loads:</p>
          <ul className="list-disc space-y-1 pl-5 text-base">
            {answer.products.map((product, index) => (
              <li key={index} className="break-words">
                {product.product_name}{product.customer_supplied ? " (customer's own)" : ''}: <span className="tabular-nums">{estimateText(product.amount, product.unit)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {!answer.leftover_is_current && <p>This leftover was not recorded for that load&apos;s current mix, so check the gallons.</p>}
      <p>Confirm counts it for you. Enter only what you add now{recipeRead ? '; the recipe below is the full plan' : ''}.</p>
    </>
  );
}

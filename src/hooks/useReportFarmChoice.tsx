import { useCallback, useEffect, useRef, useState } from 'react';
import Button from '../components/ui/Button';
import Modal from '../components/ui/Modal';
import type { ApplicatorSheetData } from '../lib/applicatorSheetData';
import { farmPartOfSheet, readReportFarms, type ReportFarm } from '../lib/reportFarms';

/** The farm with its account number, and with its fields when another farm on the job reads the same. */
function farmLabel(farm: ReportFarm, farms: ReportFarm[], sheet: ApplicatorSheetData): string {
  const plain = ({ name, account_number: account }: ReportFarm) => (account ? `${name} (${account})` : name);
  if (farms.filter((other) => plain(other) === plain(farm)).length === 1) return plain(farm);
  const fields = sheet.fields.filter((field) => field.field_id && farm.fieldIds.has(field.field_id)).map((field) => field.field_name);
  return `${plain(farm)}: ${fields.join(', ')}`;
}

type Answer = (sheet: ApplicatorSheetData | null) => void;

/**
 * Asks which farm a Chemical Application Report is for when the job covers fields of several farms. `choose` gives the sheet to print,
 * or null when the question was closed without an answer. A job of one farm is not asked about.
 */
export function useReportFarmChoice() {
  const [asking, setAsking] = useState<{ sheet: ApplicatorSheetData; farms: ReportFarm[]; unnamed: boolean } | null>(null);
  const waiting = useRef<Answer | null>(null);
  // Questions take turns: a second report waits until the first is answered.
  const lastQuestion = useRef<Promise<unknown>>(Promise.resolve());
  const left = useRef(false);

  const answer = useCallback<Answer>((sheet) => {
    const done = waiting.current;
    waiting.current = null;
    setAsking(null);
    done?.(sheet);
  }, []);

  // Leaving the page is no answer.
  useEffect(() => {
    left.current = false;
    return () => { left.current = true; waiting.current?.(null); waiting.current = null; };
  }, []);

  const choose = useCallback(async (sheet: ApplicatorSheetData): Promise<ApplicatorSheetData | null> => {
    const read = await readReportFarms(sheet).catch((error: unknown) => {
      if (left.current) return null;
      throw error;
    });
    if (!read || left.current) return null;
    const { shared, farms, unnamed } = read;
    if (!shared) return sheet;
    const question = lastQuestion.current.then(() => new Promise<ApplicatorSheetData | null>((resolve) => {
      if (left.current) { resolve(null); return; }
      waiting.current = resolve;
      setAsking({ sheet, farms, unnamed });
    }));
    lastQuestion.current = question;
    return question;
  }, []);

  const dialog = (
    <Modal open={asking !== null} onClose={() => answer(null)} title="Which farm is this report for?">
      {asking && (
        <div className="space-y-4">
          <p className="text-sm text-secondary">
            Job {asking.sheet.job_number} covers fields of more than one farm. One farm&apos;s report names only that farm, with its own
            fields and acres and its part of each product.
          </p>
          {asking.unnamed && (
            <p className="text-sm text-secondary">You cannot see every farm on this job. Ask the office for the report of a farm that is not listed.</p>
          )}
          <div className="flex flex-col gap-2">
            {asking.farms.map((farm) => (
              <Button key={farm.id} variant="secondary" showChevron={false} onClick={() => answer(farmPartOfSheet(asking.sheet, farm))}>
                {farmLabel(farm, asking.farms, asking.sheet)}
              </Button>
            ))}
            <Button variant="ghost" showChevron={false} onClick={() => answer(asking.sheet)}>
              Whole job (names every farm)
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );

  return { choose, dialog };
}

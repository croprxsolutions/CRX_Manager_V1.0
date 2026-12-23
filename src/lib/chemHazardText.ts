import { fmt4, type ChemBillingHazard } from './chemCalculator';

/** What is wrong with a flagged line and how to fix it, for the row's banner and the refused save. */
export function chemHazardText(hazard: ChemBillingHazard, total: string | number, unit: string): string {
  if (hazard.reason === 'no_acres') {
    return `Its total (${total} ${unit}) cannot be checked against its rate because the job has no acres. Add the fields treated${hazard.quantityUnit ? `, or, for a product the customer supplied, set the Unit to ${hazard.quantityUnit}` : ''}.`;
  }
  if (hazard.reason === 'fluid_on_dry') {
    return 'It is a dry product, so it cannot be measured in fluid ounces (fl oz). Pick weights for its Rate Unit and Unit.';
  }
  const overBill = hazard.billedRatio && hazard.billedRatio > 1
    ? ` — invoicing it would charge about ${fmt4(hazard.billedRatio)}× too much` : '';
  const problem = hazard.reason === 'rate_unit'
    ? `Its quantity (${total}) looks counted in ${hazard.quantityUnit}, but its cost and price are quoted per ${hazard.priceUnit}${overBill}.`
    : `Its total (${total} ${unit}) does not match its rate on these acres.`;
  return `${problem} Re-type the rate per acre to work the total out again in ${hazard.priceUnit}, or re-type the total to work out the rate.`;
}

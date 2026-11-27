import { BUSINESS_TIMEZONE, todayInBusinessTz } from './dateUtils';
import type { SeasonAcresReportRow } from './fieldSeasonReportsApi';

const businessTimeFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: BUSINESS_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function businessDateOnly(timestamp: string): string {
  return todayInBusinessTz(new Date(timestamp));
}

export function businessTimeOnly(timestamp: string): string {
  return businessTimeFormat.format(new Date(timestamp));
}

export function businessDateTime(timestamp: string): string {
  return `${businessDateOnly(timestamp)} ${businessTimeOnly(timestamp)}`;
}

export function growerDisplayNames(rows: SeasonAcresReportRow[]): Map<string, string> {
  const firstJobByCustomer = new Map<string, SeasonAcresReportRow>();
  rows.forEach((row) => {
    if (!firstJobByCustomer.has(row.customerId)) firstJobByCustomer.set(row.customerId, row);
  });
  const nameCounts = new Map<string, number>();
  firstJobByCustomer.forEach((row) => {
    nameCounts.set(row.customerName, (nameCounts.get(row.customerName) ?? 0) + 1);
  });
  return new Map([...firstJobByCustomer.entries()].map(([customerId, row]) => [
    customerId,
    (nameCounts.get(row.customerName) ?? 0) > 1
      ? `${row.customerName} [${row.jobNumber || row.jobId}]`
      : row.customerName,
  ]));
}

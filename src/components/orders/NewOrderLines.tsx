import { useIsBelowLg } from '../../hooks/mediaQuery';
import NewOrderLineCards from './NewOrderLineCards';
import NewOrderLinesTable from './NewOrderLinesTable';
import type { NewOrderLinesProps } from './NewOrderLineParts';

/** T1.6: one layout per width, never both in the page: a table from 1024 px up, cards below. */
export default function NewOrderLines(props: NewOrderLinesProps) {
  return useIsBelowLg() ? <NewOrderLineCards {...props} /> : <NewOrderLinesTable {...props} />;
}

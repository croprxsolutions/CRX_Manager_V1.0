import { useRef, type ComponentProps } from 'react';
import QuotePriceNote, { type QuoteNoteMessage } from '../pricing/QuotePriceNote';

type Props = Omit<ComponentProps<typeof QuotePriceNote>, 'onMessage'> & {
  onMessage: (message: QuoteNoteMessage | null, from: object) => void;
};

/** T1.4's note, telling the page which mounted note speaks: a table/cards switch mounts a new one for the same line. */
export default function LineQuoteNote({ onMessage, ...note }: Props) {
  const self = useRef({});
  return <QuotePriceNote {...note} onMessage={(message) => onMessage(message, self.current)} />;
}

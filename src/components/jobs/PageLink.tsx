// A link shown only to someone who has the page it opens; anyone else sees `otherwise`.
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useHasPage } from '../../hooks/useHasPage';

export default function PageLink({ to, children, otherwise = null }: { to: string; children: ReactNode; otherwise?: ReactNode }) {
  return useHasPage()(to)
    ? <Link to={to} className="inline-flex min-h-11 items-center whitespace-nowrap font-medium text-crx-green underline">{children}</Link>
    : otherwise;
}

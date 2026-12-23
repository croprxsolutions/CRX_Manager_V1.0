import { lazy, type ComponentType } from 'react';
import ErrorBoundary from './ErrorBoundary';

/**
 * React.lazy for an optional part of a page, such as a map. The part gets its own error boundary, so one that
 * cannot load leaves the rest of the page, and anything typed into it, in place. Whole pages use React.lazy: the
 * router already wraps each of them.
 */
export function lazyPanel<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P> {
  const Panel = lazy(load) as unknown as ComponentType<P>;
  return (props) => (
    <ErrorBoundary inline>
      <Panel {...props} />
    </ErrorBoundary>
  );
}

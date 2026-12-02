import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MapPictureNotice from './MapPictureNotice';

const drawingNotice = '.crx-field-setup-drawing [class~="max-sm:[.crx-field-setup-drawing_&]:sr-only"]';
const drawingRetry = '.crx-field-setup-drawing [class~="max-sm:[.crx-field-setup-drawing_&]:hidden"]';

describe('MapPictureNotice', () => {
  it.each([
    { context: 'inside', className: 'crx-field-setup-drawing', applies: true },
    { context: 'outside', className: undefined, applies: false },
  ])('scopes the phone drawing styles $context the drawing container', ({ className, applies }) => {
    render(
      <div className={className}>
        <MapPictureNotice message="Google picture unavailable" onRetry={vi.fn()} />
      </div>,
    );

    expect(screen.getByRole('status').matches(drawingNotice)).toBe(applies);
    expect(screen.getByRole('button', { name: 'Retry' }).matches(drawingRetry)).toBe(applies);
  });
});

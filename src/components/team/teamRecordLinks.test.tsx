import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import EntityBadge from './EntityBadge';
import StaleTasksAlert from './StaleTasksAlert';
import type { ExtendedTeamNote, LinkedEntityType } from '../../types';

// A task overdue long enough to show in the alert, linked to the given record.
function overdueTask(linkType: string, linkId = 'record-1'): ExtendedTeamNote {
  return {
    id: `note-${linkType}`, title: `Task for ${linkType}`, is_completed: false, deleted_at: null,
    due_date: '2020-01-01', linked_entity_type: linkType, linked_entity_id: linkId, assignee: null,
  } as unknown as ExtendedTeamNote;
}

function renderAlert(notes: ExtendedTeamNote[]) {
  return render(<MemoryRouter><StaleTasksAlert notes={notes} onClickNote={() => {}} /></MemoryRouter>);
}

describe('Team Board record links', () => {
  it.each([
    ['invoice', '/invoices/record-1'],
    ['product', '/products/record-1'],
    ['purchase_order', '/purchase-orders/record-1'],
  ])('the overdue alert opens a %s link at the same page as the record badge', (type, path) => {
    renderAlert([overdueTask(type)]);
    // invoice and product links used to point at '#', a dead link.
    expect(screen.getByRole('link', { name: type.replace(/_/g, ' ') })).toHaveAttribute('href', path);
    render(<MemoryRouter><EntityBadge entityType={type as LinkedEntityType} entityId="record-1" /></MemoryRouter>);
    expect(screen.getAllByRole('link').some((link) => link.getAttribute('href') === path)).toBe(true);
  });

  it('shows an unknown link type as plain text in the overdue alert, not a dead link', () => {
    renderAlert([overdueTask('field_visit')]);
    expect(screen.getByText('field visit')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'field visit' })).toBeNull();
  });

  it('shows an unknown link type as a plain badge instead of breaking the card', () => {
    render(<MemoryRouter><EntityBadge entityType={'field_visit' as LinkedEntityType} entityId="x" label="North visit" /></MemoryRouter>);
    expect(screen.getByText('North visit')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

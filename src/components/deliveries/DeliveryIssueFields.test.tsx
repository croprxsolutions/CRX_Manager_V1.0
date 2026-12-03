import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { DeliveryIssueType } from '../../types';
import DeliveryIssueFields from './DeliveryIssueFields';

const issueLabel = 'Report an issue (optional)';
const noteLabel = 'Describe the issue';

describe('DeliveryIssueFields', () => {
  it('offers the supported issue types and starts with no issue or note required', () => {
    render(<DeliveryIssueFields idPrefix="stop" issue={{
      type: 'none', notes: '', onTypeChange: vi.fn(), onNotesChange: vi.fn(),
    }} />);

    const select = screen.getByRole('combobox', { name: issueLabel });
    expect(select).toHaveValue('none');
    expect(select).not.toBeRequired();
    expect(within(select).getAllByRole<HTMLOptionElement>('option').map(({ value, text }) => [value, text])).toEqual([
      ['none', 'None'],
      ['customer_not_home', 'Customer Not Home'],
      ['gate_locked', 'Gate Locked'],
      ['road_blocked', 'Road Blocked'],
      ['wrong_address', 'Wrong Address'],
      ['refused', 'Refused'],
      ['weather', 'Weather'],
      ['other', 'Other'],
    ]);
    expect(screen.queryByRole('textbox', { name: noteLabel })).not.toBeInTheDocument();
  });

  it('lets the driver enter an optional note for an issue and clears it when None is selected', () => {
    function IssueForm() {
      const [type, onTypeChange] = useState<DeliveryIssueType>('none');
      const [notes, onNotesChange] = useState('');
      return <DeliveryIssueFields idPrefix="stop" issue={{ type, notes, onTypeChange, onNotesChange }} />;
    }

    render(<IssueForm />);
    const select = screen.getByRole('combobox', { name: issueLabel });
    fireEvent.change(select, { target: { value: 'other' } });
    const note = screen.getByRole('textbox', { name: noteLabel });
    expect(note).not.toBeRequired();
    fireEvent.change(note, { target: { value: 'One jug cracked' } });
    expect(note).toHaveValue('One jug cracked');

    fireEvent.change(select, { target: { value: 'gate_locked' } });
    expect(screen.getByRole('textbox', { name: noteLabel })).toHaveValue('One jug cracked');

    fireEvent.change(select, { target: { value: 'none' } });
    expect(screen.queryByRole('textbox', { name: noteLabel })).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'other' } });
    expect(screen.getByRole('textbox', { name: noteLabel })).toHaveValue('');
  });
});

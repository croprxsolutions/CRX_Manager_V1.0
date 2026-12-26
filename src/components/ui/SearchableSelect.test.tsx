import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import SearchableSelect from './SearchableSelect';
import Modal from './Modal';

const options = [
  { value: 'north', label: 'North Farm', sublabel: '1001' },
  { value: 'south', label: 'South Farm', sublabel: '2002' },
  { value: 'west', label: 'West Field', sublabel: '3003' },
];

describe('SearchableSelect', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reveals the keyboard highlight before committing it', () => {
    const choose = vi.fn();
    render(<SearchableSelect options={options} value="" onChange={choose} />);
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    const [, south] = screen.getAllByRole('option');
    const list = screen.getByRole('listbox');
    Object.defineProperty(list, 'clientHeight', { value: 40 });
    Object.defineProperty(south, 'offsetTop', { value: 40 });
    Object.defineProperty(south, 'offsetHeight', { value: 40 });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(list.scrollTop).toBe(40);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(list.scrollTop).toBe(0);
    expect(choose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(choose).toHaveBeenCalledWith('north');
  });

  it('filters options by label and sublabel', () => {
    render(<SearchableSelect options={options} value="" onChange={vi.fn()} label="Customer" />);

    fireEvent.change(screen.getByRole('combobox', { name: 'Customer' }), { target: { value: '2002' } });

    expect(screen.getByRole('option', { name: /south farm/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /north farm/i })).not.toBeInTheDocument();
  });

  it('selects a clicked option', () => {
    const onChange = vi.fn();
    render(<SearchableSelect options={options} value="" onChange={onChange} label="Customer" />);

    fireEvent.click(screen.getByRole('combobox', { name: 'Customer' }));
    fireEvent.click(screen.getByRole('option', { name: /south farm/i }));

    expect(onChange).toHaveBeenCalledWith('south');
  });

  it('selects the highlighted option with Enter', () => {
    const onChange = vi.fn();
    render(<SearchableSelect options={options} value="" onChange={onChange} label="Customer" />);
    const input = screen.getByRole('combobox', { name: 'Customer' });

    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledWith('south');
  });

  it('uses the latest selection callback while the list is open', () => {
    const oldChange = vi.fn();
    const newChange = vi.fn();
    const { rerender } = render(<SearchableSelect options={options} value="" onChange={oldChange} />);
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);

    rerender(<SearchableSelect options={options} value="" onChange={newChange} />);
    fireEvent.click(screen.getByRole('option', { name: /South Farm/ }));

    expect(oldChange).not.toHaveBeenCalled();
    expect(newChange).toHaveBeenCalledWith('south');
  });

  it('updates option labels and sublabels when options change while open', () => {
    const onChange = vi.fn();
    const changedOptions = [
      { value: 'north', label: 'North Farm updated', sublabel: 'new 1001' },
      ...options.slice(1),
    ];
    const { rerender } = render(<SearchableSelect options={options} value="" onChange={onChange} />);
    fireEvent.focus(screen.getByRole('combobox'));

    rerender(<SearchableSelect options={changedOptions} value="" onChange={onChange} />);

    expect(screen.getByRole('option', { name: /North Farm updated\s*new 1001/ })).toBeInTheDocument();
    expect(screen.queryByText('North Farm')).not.toBeInTheDocument();
    expect(screen.queryByText('1001')).not.toBeInTheDocument();
  });

  it('does not commit a selection change while typing', () => {
    const onChange = vi.fn();
    render(<SearchableSelect options={options} value="north" onChange={onChange} label="Customer" />);

    fireEvent.change(screen.getByRole('combobox', { name: 'Customer' }), { target: { value: 'North' } });

    expect(onChange).not.toHaveBeenCalled();
  });

  it('commits a clear when a selected field is emptied and blurred', () => {
    const onChange = vi.fn();
    render(<SearchableSelect options={options} value="north" onChange={onChange} label="Customer" />);
    const input = screen.getByRole('combobox', { name: 'Customer' });

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);

    expect(onChange).toHaveBeenCalledWith('');
  });

  it('commits a clear synchronously after selecting an option and blurring empty text', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <SearchableSelect options={options} value="" onChange={onChange} label="Customer" />
    );
    const input = screen.getByRole('combobox', { name: 'Customer' });

    fireEvent.focus(input);
    const option = screen.getByRole('option', { name: /north farm/i });
    fireEvent.mouseDown(option);
    fireEvent.click(option);
    rerender(<SearchableSelect options={options} value="north" onChange={onChange} label="Customer" />);
    onChange.mockClear();

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);

    expect(onChange).toHaveBeenCalledWith('');
  });

  it('restores the selected label when a partial query is blurred', () => {
    const onChange = vi.fn();
    render(<SearchableSelect options={options} value="north" onChange={onChange} label="Customer" />);
    const input = screen.getByRole('combobox', { name: 'Customer' });

    fireEvent.change(input, { target: { value: 'North' } });
    fireEvent.blur(input);

    expect(input).toHaveValue('North Farm');
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each(['South', ''])('Escape puts the chosen name back after typing "%s", and leaving the box keeps the choice', (typed) => {
    const onChange = vi.fn();
    render(<SearchableSelect options={options} value="north" onChange={onChange} label="Customer" />);
    const input = screen.getByRole('combobox', { name: 'Customer' });
    fireEvent.change(input, { target: { value: typed } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveValue('North Farm');
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('inside a dialog, the first Escape closes the list and the second closes the dialog', () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} title="Pick">
        <SearchableSelect options={options} value="" onChange={vi.fn()} label="Customer" />
      </Modal>,
    );
    const input = screen.getByRole('combobox', { name: 'Customer' });
    fireEvent.click(input);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

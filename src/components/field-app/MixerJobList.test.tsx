import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MixerJobList from './MixerJobList';
import type { MixableJob, MixInput } from './mixerTabletApi';

const input = (patch: Partial<MixInput>): MixInput => ({
  product_id: 'p', product_name: 'Alpha', rate_per_acre: 0.25, rate_unit: 'gal/ac', amount: 2.5, unit: 'gal', source_label: null, customer_supplied: false, warehouse: null, ...patch,
});
const job: MixableJob = {
  job_id: 'job-1', job_number: 'J-1', customer_name: 'Farm', field_names: ['North'], rig_id: null, rig_name: null, planned_acres: 10, acres_sprayed_to_date: 0, acres_left: 10,
  latest_mix: [input({}), input({ product_name: 'Beta', rate_unit: 'Gal' }), input({ product_name: 'Delta', rate_unit: null }), input({ product_name: 'Echo', amount: 0 }), input({ product_name: 'Gamma', rate_per_acre: null, rate_unit: null, amount: 1 })], rig_last_load: null, carried_leftover_gallons: null,
};

describe('the last mix on the job list', () => {
  it('gives the rate of a planned product and the amount of one without a rate', () => {
    render(<MixerJobList jobs={[job]} selected={new Set()} onToggle={vi.fn()} onOpenLoad={vi.fn()} onListLoads={vi.fn()} busy={false} />);
    expect(screen.getByText('Last mix: Alpha 0.25 gal/ac, Beta 0.25 Gal/ac, Delta 0.25/ac, Echo 0 gal mixed, Gamma 1 gal mixed')).toBeInTheDocument();
  });
});

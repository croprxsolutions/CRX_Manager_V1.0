import { createRequire } from 'node:module';
import { vi } from 'vitest';

// Protecting a sheet hashes its password 100,000 times, about two thirds of the time these
// workbook tests took. No test opens a sheet by its password, so give back a fixed hash.
const encryptor = createRequire(import.meta.url)('exceljs/lib/utils/encryptor.js') as {
  convertPasswordToHash: (...args: unknown[]) => string;
};
vi.spyOn(encryptor, 'convertPasswordToHash').mockReturnValue('test-hash');

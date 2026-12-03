import { nightsBetween, parseIsoDate, validateSearchInput } from '../src/shared/validation';

describe('validateSearchInput', () => {
  const valid = { city: '  New   York ', checkIn: '2030-01-10', checkOut: '2030-01-12' };

  it('accepts and normalises a valid request', () => {
    expect(validateSearchInput(valid)).toEqual({
      ok: true,
      errors: {},
      value: { city: 'New York', checkIn: '2030-01-10', checkOut: '2030-01-12' },
    });
  });

  it('requires every field', () => {
    const { ok, errors } = validateSearchInput({});
    expect(ok).toBe(false);
    expect(Object.keys(errors).sort()).toEqual(['checkIn', 'checkOut', 'city']);
  });

  it('rejects malformed and impossible dates', () => {
    expect(validateSearchInput({ ...valid, checkIn: '10/01/2030' }).errors.checkIn).toBeDefined();
    expect(validateSearchInput({ ...valid, checkIn: '2030-02-30' }).errors.checkIn).toBeDefined();
  });

  it('requires check-out after check-in', () => {
    expect(validateSearchInput({ ...valid, checkOut: '2030-01-10' }).errors.checkOut).toMatch(/after check-in/);
    expect(validateSearchInput({ ...valid, checkOut: '2030-01-09' }).errors.checkOut).toMatch(/after check-in/);
  });

  it('limits the stay length', () => {
    expect(validateSearchInput({ ...valid, checkOut: '2030-03-01' }).errors.checkOut).toMatch(/30 nights/);
  });

  it('rejects past check-in dates when today is given', () => {
    expect(validateSearchInput(valid, { today: '2030-01-11' }).errors.checkIn).toMatch(/past/);
    expect(validateSearchInput(valid, { today: '2030-01-10' }).ok).toBe(true);
  });

  it('validates the simulate option', () => {
    expect(validateSearchInput({ ...valid, simulate: { A: 'error' } }).value?.simulate).toEqual({ A: 'error' });
    expect(validateSearchInput({ ...valid, simulate: { C: 'error' } }).errors.simulate).toBeDefined();
    expect(validateSearchInput({ ...valid, simulate: { A: 'explode' } }).errors.simulate).toBeDefined();
  });
});

describe('date helpers', () => {
  it('parses ISO dates strictly', () => {
    expect(parseIsoDate('2030-01-01')?.toISOString()).toBe('2030-01-01T00:00:00.000Z');
    expect(parseIsoDate('2030-13-01')).toBeNull();
    expect(parseIsoDate(42)).toBeNull();
  });

  it('counts nights', () => {
    expect(nightsBetween('2030-03-30', '2030-04-02')).toBe(3);
  });
});

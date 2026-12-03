import { FormEvent, useState } from 'react';
import { addDays, isoDate, nights } from '../dates';
import { SearchRequest, SUPPLIER_BEHAVIORS, SupplierBehavior, SupplierName } from '../types';

const CITIES = ['Delhi', 'Mumbai', 'Goa', 'Bangalore', 'Paris', 'London', 'New York', 'Tokyo', 'Dubai', 'Singapore'];

interface Props {
  disabled: boolean;
  onSearch: (request: SearchRequest) => void;
}

export function SearchForm({ disabled, onSearch }: Props) {
  const today = isoDate(new Date());
  const [city, setCity] = useState('');
  const [checkIn, setCheckIn] = useState(addDays(today, 1));
  const [checkOut, setCheckOut] = useState(addDays(today, 3));
  const [simulate, setSimulate] = useState<Record<SupplierName, SupplierBehavior | ''>>({ A: '', B: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});

  function validate(): Record<string, string> {
    const e: Record<string, string> = {};
    if (!city.trim()) e.city = 'Please enter a city.';
    if (!checkIn) e.checkIn = 'Please choose a check-in date.';
    else if (checkIn < today) e.checkIn = 'Check-in cannot be in the past.';
    if (!checkOut) e.checkOut = 'Please choose a check-out date.';
    else if (checkIn && nights(checkIn, checkOut) < 1) e.checkOut = 'Check-out must be after check-in.';
    else if (checkIn && nights(checkIn, checkOut) > 30) e.checkOut = 'Stays are limited to 30 nights.';
    return e;
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    const chosen = Object.fromEntries(Object.entries(simulate).filter(([, v]) => v)) as SearchRequest['simulate'];
    onSearch({ city: city.trim(), checkIn, checkOut, ...(chosen && Object.keys(chosen).length ? { simulate: chosen } : {}) });
  }

  return (
    <form className="card search-form" onSubmit={submit} noValidate>
      <div className="fields">
        <div className="field">
          <label htmlFor="city">City</label>
          <input
            id="city"
            name="city"
            list="cities"
            value={city}
            placeholder="e.g. Paris"
            onChange={(e) => setCity(e.target.value)}
            aria-invalid={!!errors.city}
            aria-describedby={errors.city ? 'city-error' : undefined}
          />
          <datalist id="cities">
            {CITIES.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          {errors.city && <span id="city-error" className="field-error">{errors.city}</span>}
        </div>
        <div className="field">
          <label htmlFor="checkIn">Check-in</label>
          <input
            id="checkIn"
            type="date"
            name="checkIn"
            value={checkIn}
            min={today}
            onChange={(e) => setCheckIn(e.target.value)}
            aria-invalid={!!errors.checkIn}
            aria-describedby={errors.checkIn ? 'checkIn-error' : undefined}
          />
          {errors.checkIn && <span id="checkIn-error" className="field-error">{errors.checkIn}</span>}
        </div>
        <div className="field">
          <label htmlFor="checkOut">Check-out</label>
          <input
            id="checkOut"
            type="date"
            name="checkOut"
            value={checkOut}
            min={checkIn ? addDays(checkIn, 1) : today}
            onChange={(e) => setCheckOut(e.target.value)}
            aria-invalid={!!errors.checkOut}
            aria-describedby={errors.checkOut ? 'checkOut-error' : undefined}
          />
          {errors.checkOut && <span id="checkOut-error" className="field-error">{errors.checkOut}</span>}
        </div>
        <button type="submit" disabled={disabled}>
          {disabled ? 'Searching…' : 'Search'}
        </button>
      </div>

      <details className="simulate">
        <summary>Simulate supplier behaviour (dev)</summary>
        <p className="hint">Force how each mock supplier responds, to try the error, timeout and retry paths.</p>
        <div className="fields">
          {(['A', 'B'] as const).map((s) => (
            <div className="field" key={s}>
              <label htmlFor={`simulate${s}`}>Supplier {s}</label>
              <select
                id={`simulate${s}`}
                name={`simulate${s}`}
                value={simulate[s]}
                onChange={(e) => setSimulate({ ...simulate, [s]: e.target.value as SupplierBehavior | '' })}
              >
                <option value="">server default</option>
                {SUPPLIER_BEHAVIORS.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
      </details>
    </form>
  );
}

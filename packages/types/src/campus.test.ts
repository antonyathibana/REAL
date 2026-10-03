import { describe, expect, it } from 'vitest';
import {
  academicYearStart,
  batchForYearOfStudy,
  batchLabel,
  collegeEmailProblem,
  splitEmail,
  yearOfStudyForBatch,
  yearOfStudyLabel,
} from './campus';

const on = (iso: string) => new Date(`${iso}T12:00:00Z`);

describe('college email parsing', () => {
  it('splits an address into a lower-cased local part and domain', () => {
    expect(splitEmail('  Asha.R@College.AC.in ')).toEqual({ local: 'asha.r', domain: 'college.ac.in' });
    expect(splitEmail('a@b@students.college.edu')).toEqual({ local: 'a@b', domain: 'students.college.edu' });
  });

  it('has no domain to offer for a malformed address', () => {
    for (const bad of ['', 'asha', '@college.edu', 'asha@', 'asha@college', 'asha@-college.edu', 'asha@college..edu', 'asha@col lege.edu']) {
      expect(splitEmail(bad), bad).toBeNull();
    }
  });

  it('takes the domain after the LAST @, so a quoted local part cannot smuggle one in', () => {
    // If the first @ were used, this address would look like it is at college.ac.in.
    expect(splitEmail('student@college.ac.in@evil.example')?.domain).toBe('evil.example');
  });

  it('refuses +tag aliases, which would let one inbox verify many accounts', () => {
    expect(collegeEmailProblem('asha@college.ac.in')).toBeNull();
    expect(collegeEmailProblem('asha+two@college.ac.in')).toMatch(/\+/);
    expect(collegeEmailProblem('nope')).toMatch(/valid email/);
  });
});

describe('academic years and batches', () => {
  it('starts a new academic year in June', () => {
    expect(academicYearStart(on('2026-05-31'))).toBe(2025);
    expect(academicYearStart(on('2026-06-01'))).toBe(2026);
    expect(academicYearStart(on('2027-03-15'))).toBe(2026);
  });

  it('derives the intake from the year of study', () => {
    expect(batchForYearOfStudy(1, 3, on('2026-10-02'))).toEqual({ startYear: 2026, endYear: 2029 });
    expect(batchForYearOfStudy(2, 3, on('2026-10-02'))).toEqual({ startYear: 2025, endYear: 2028 });
    expect(batchForYearOfStudy(2, 2, on('2027-02-01'))).toEqual({ startYear: 2025, endYear: 2027 });
  });

  it('rejects a year the course does not have', () => {
    expect(batchForYearOfStudy(0, 3)).toBeNull();
    expect(batchForYearOfStudy(4, 3)).toBeNull();
    expect(batchForYearOfStudy(1.5, 3)).toBeNull();
    expect(batchForYearOfStudy(1, 0)).toBeNull();
    expect(batchForYearOfStudy(Number.NaN, 3)).toBeNull();
  });

  it('advances the year of study with the calendar and stops at graduation', () => {
    const batch = { startYear: 2025, endYear: 2028 };
    expect(yearOfStudyForBatch(batch, on('2025-07-01'))).toBe(1);
    expect(yearOfStudyForBatch(batch, on('2026-10-02'))).toBe(2);
    expect(yearOfStudyForBatch(batch, on('2028-05-01'))).toBe(3);
    expect(yearOfStudyForBatch(batch, on('2028-06-01'))).toBeNull();
    expect(yearOfStudyForBatch(batch, on('2025-01-01'))).toBeNull();
  });

  it('round-trips: the batch chosen for a year reports that same year', () => {
    const now = on('2026-10-02');
    for (const duration of [1, 2, 3, 4, 5]) {
      for (let year = 1; year <= duration; year += 1) {
        expect(yearOfStudyForBatch(batchForYearOfStudy(year, duration, now)!, now)).toBe(year);
      }
    }
  });

  it('labels years and batches', () => {
    expect([1, 2, 3, 4, 5].map(yearOfStudyLabel)).toEqual(['1st year', '2nd year', '3rd year', '4th year', '5th year']);
    expect(batchLabel({ startYear: 2025, endYear: 2028 })).toBe('2025–2028');
  });
});

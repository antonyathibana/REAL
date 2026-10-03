import { campusConfig } from '@app/config/limits';

/**
 * Campus rules shared by the API (which enforces them) and the web app (which
 * only previews them). Pure functions: no I/O, no clock unless one is passed.
 *
 * Nothing here decides *which* college an address belongs to. That lookup is
 * the API's alone, against the `college_domains` table.
 */

export interface EmailParts {
  /** Everything before the last `@`, lower-cased. */
  local: string;
  /** Host part, lower-cased, without a trailing dot. */
  domain: string;
}

/** Split an address into local part and domain. Null when it has no usable domain. */
export function splitEmail(email: string): EmailParts | null {
  const value = email.trim().toLowerCase();
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1) return null;
  const domain = value.slice(at + 1).replace(/\.$/, '');
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)) return null;
  return { local: value.slice(0, at), domain };
}

/**
 * Why an address cannot be used as a college identity, or null when it can.
 *
 * `name+tag@college.edu` reaches the same inbox as `name@college.edu`, so
 * accepting tags would let one student hold many "verified" accounts.
 */
export function collegeEmailProblem(email: string): string | null {
  const parts = splitEmail(email);
  if (!parts) return 'Enter a valid email address';
  if (parts.local.includes('+')) return 'Use your college email address without a “+” tag';
  return null;
}

/**
 * The calendar year in which the academic year containing `at` began.
 * With a June start, March 2027 belongs to the academic year that began in 2026.
 */
export function academicYearStart(at: Date = new Date()): number {
  const year = at.getUTCFullYear();
  return at.getUTCMonth() + 1 >= campusConfig.academicYearStartMonth ? year : year - 1;
}

export interface BatchYears {
  startYear: number;
  endYear: number;
}

/**
 * The intake a student belongs to, from the year of study they report.
 * A 2nd-year student of a 3-year course in academic year 2026 joined in 2025
 * and finishes in 2028. Null when the year is outside the course's length.
 */
export function batchForYearOfStudy(yearOfStudy: number, durationYears: number, at: Date = new Date()): BatchYears | null {
  if (!Number.isInteger(yearOfStudy) || !Number.isInteger(durationYears)) return null;
  if (durationYears < 1 || yearOfStudy < 1 || yearOfStudy > durationYears) return null;
  const startYear = academicYearStart(at) - (yearOfStudy - 1);
  return { startYear, endYear: startYear + durationYears };
}

/**
 * Which year of the course a batch is in right now: 1-based, or null once the
 * batch has finished (or before it has started). Derived from the batch, so
 * it advances every academic year without anything being rewritten.
 */
export function yearOfStudyForBatch(batch: BatchYears, at: Date = new Date()): number | null {
  const year = academicYearStart(at) - batch.startYear + 1;
  const duration = batch.endYear - batch.startYear;
  return year >= 1 && year <= duration ? year : null;
}

const ORDINALS = ['1st', '2nd', '3rd'];

/** "1st year", "2nd year" … */
export function yearOfStudyLabel(yearOfStudy: number): string {
  return `${ORDINALS[yearOfStudy - 1] ?? `${yearOfStudy}th`} year`;
}

/** "2025–2028" */
export function batchLabel(batch: BatchYears): string {
  return `${batch.startYear}–${batch.endYear}`;
}

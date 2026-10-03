import type { Prisma } from '@app/database';
import {
  academicYearStart,
  batchForYearOfStudy,
  batchLabel,
  yearOfStudyForBatch,
  type CampusView,
  type OnboardingInput,
  type OnboardingOptionsView,
  type ProfileCampusView,
} from '@app/types';
import { deps } from '../../core/deps';
import { Errors } from '../../core/errors';
import type { RequestMeta } from '../../core/http';
import { audit } from '../../core/audit';

/**
 * Reading and completing a student's place in their college.
 *
 * Which college an address belongs to, and the code-and-ticket exchange that
 * proves it, live in `../auth/signup.service`. This module starts where that
 * one ends: the membership that already exists, and the academic choices that
 * finish it.
 *
 * Nothing here trusts a client. The catalogue is scoped to the caller's own
 * college, and every id they send is re-read inside that college and checked
 * against the ids they sent alongside it.
 */

/**
 * Everything about a membership that is safe to hand to its owner, in one
 * select. Deliberately excludes `verifiedDomain`: the campus view is embedded
 * in `/auth/me`, which the web app may log, cache or send to analytics.
 */
export const campusSelect = {
  role: true,
  onboardedAt: true,
  college: { select: { id: true, name: true, shortName: true } },
  department: { select: { id: true, name: true } },
  course: { select: { id: true, name: true, durationYears: true } },
  batch: { select: { startYear: true, endYear: true } },
} satisfies Prisma.CollegeMembershipSelect;

export type CampusRow = Prisma.CollegeMembershipGetPayload<{ select: typeof campusSelect }>;

export function toCampusView(m: CampusRow): CampusView {
  return {
    college: { id: m.college.id, name: m.college.name, shortName: m.college.shortName },
    role: m.role,
    onboarded: m.onboardedAt !== null,
    department: m.department,
    course: m.course,
    batch: m.batch,
    // Derived from the batch, so a batch advances a year without a migration.
    yearOfStudy: m.batch ? yearOfStudyForBatch({ startYear: m.batch.startYear, endYear: m.batch.endYear }) : null,
  };
}

/**
 * The college new students may currently join, or null when the beta is
 * closed. During launch there is exactly one; adding another is another row,
 * not a code change. The earliest open college is used for the message so the
 * answer stays stable while more than one is being prepared.
 */
export async function getOpenCollege(): Promise<{ name: string; shortName: string | null } | null> {
  // Name only: this is what signed-out pages and error messages are worded
  // with, so nothing internal (ids, domains) belongs in it. A college with no
  // verified domain cannot actually be joined, so it does not count as open.
  return deps.prisma.college.findFirst({
    where: { status: 'ACTIVE', registrationOpen: true, domains: { some: { verifiedAt: { not: null } } } },
    orderBy: { createdAt: 'asc' },
    select: { name: true, shortName: true },
  });
}

/**
 * What another student is allowed to see of a profile's academic details.
 *
 * Shown only to students of the *same* college: the college itself, and —
 * unless the owner has hidden them — department, course, batch and year.
 * Never the college email, and nothing at all to a viewer outside the college.
 * `viewerId === userId` is the owner seeing themselves.
 */
export async function getProfileCampus(viewerId: string | null, userId: string): Promise<ProfileCampusView | null> {
  const isSelf = viewerId === userId;
  const member = await deps.prisma.collegeMembership.findUnique({
    where: { userId },
    select: {
      onboardedAt: true,
      collegeId: true,
      college: { select: { name: true } },
      department: { select: { name: true } },
      course: { select: { name: true } },
      batch: { select: { startYear: true, endYear: true } },
      user: { select: { privacy: { select: { showAcademicInfo: true } } } },
    },
  });
  if (!member) return null;

  // Which college someone attends is for their own campus to see. A viewer
  // from outside it (staff, or in future a student of another college) is
  // told nothing.
  const sameCollege = isSelf || member.collegeId === (await viewerCollegeId(viewerId));
  if (!sameCollege) return null;
  // Inside the college, the owner may still hide department, course and year.
  if (!isSelf && member.user.privacy?.showAcademicInfo === false) {
    return { college: member.college.name, department: null, course: null, batch: null, yearOfStudy: null };
  }

  const batch = member.batch;
  return {
    college: member.college.name,
    department: member.department?.name ?? null,
    course: member.course?.name ?? null,
    batch: batch ? batchLabel({ startYear: batch.startYear, endYear: batch.endYear }) : null,
    yearOfStudy: batch ? yearOfStudyForBatch({ startYear: batch.startYear, endYear: batch.endYear }) : null,
  };
}

async function viewerCollegeId(viewerId: string | null): Promise<string | null> {
  if (!viewerId) return null;
  const m = await deps.prisma.collegeMembership.findUnique({ where: { userId: viewerId }, select: { collegeId: true } });
  return m?.collegeId ?? null;
}

/** The caller's own campus, or null for staff and pre-campus accounts. */
export async function campusMembership(userId: string): Promise<CampusView | null> {
  const m = await deps.prisma.collegeMembership.findUnique({ where: { userId }, select: campusSelect });
  return m ? toCampusView(m) : null;
}

/**
 * REAL is college-only: a session with no membership has no campus, so
 * campus-scoped endpoints reject it. This is the server-side half of a rule
 * the frontend must never be trusted to enforce on its own.
 */
export async function requireMembership(userId: string) {
  const m = await deps.prisma.collegeMembership.findUnique({
    where: { userId },
    select: { id: true, userId: true, collegeId: true, role: true, onboardedAt: true, verifiedDomain: true },
  });
  if (!m) {
    throw Errors.forbidden('REAL is for verified students of a participating college.');
  }
  return m;
}

/**
 * What the onboarding screen may offer: this student's own college and
 * nothing else. A second college is never visible from inside the first.
 */
export async function onboardingOptions(userId: string): Promise<OnboardingOptionsView> {
  const membership = await requireMembership(userId);
  const college = await deps.prisma.college.findUnique({
    where: { id: membership.collegeId },
    select: {
      id: true,
      name: true,
      shortName: true,
      departments: {
        where: { isActive: true },
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          courses: {
            where: { isActive: true },
            orderBy: { name: 'asc' },
            select: { id: true, name: true, durationYears: true },
          },
        },
      },
    },
  });
  if (!college) throw Errors.notFound('College');
  return {
    college: { id: college.id, name: college.name, shortName: college.shortName },
    academicYear: academicYearStart(),
    // A department with no active course cannot be chosen, so it is not offered.
    departments: college.departments.filter((d) => d.courses.length > 0),
  };
}

/**
 * Record a department, a course and a year on the membership.
 *
 * Every submission is validated, including one from a student who is already
 * onboarded: they may correct a wrong choice later, but an id from another
 * college is refused however many times it is sent.
 *
 * The year is not stored: it is derived from the batch, which is derived from
 * the year and the course length. That keeps "3rd year" correct next June
 * without anything being rewritten.
 */
export async function completeOnboarding(userId: string, input: OnboardingInput, meta: RequestMeta): Promise<CampusView> {
  const membership = await requireMembership(userId);

  // Each id is re-read inside the caller's own college, so a department or
  // course belonging to another college never matches — and the two are
  // checked against each other.
  const department = await deps.prisma.department.findFirst({
    where: { id: input.departmentId, collegeId: membership.collegeId, isActive: true },
    select: { id: true },
  });
  if (!department) throw Errors.field('departmentId', 'Choose a department from the list.');

  const course = await deps.prisma.course.findFirst({
    where: { id: input.courseId, collegeId: membership.collegeId, departmentId: department.id, isActive: true },
    select: { id: true, departmentId: true, durationYears: true },
  });
  if (!course) throw Errors.field('courseId', 'Choose a course that belongs to the department you picked.');

  const batch = batchForYearOfStudy(input.yearOfStudy, course.durationYears);
  if (!batch) throw Errors.field('yearOfStudy', `Choose a year between 1 and ${course.durationYears} for this course.`);

  const batchRow = await deps.prisma.batch.upsert({
    where: { courseId_startYear: { courseId: course.id, startYear: batch.startYear } },
    create: { collegeId: membership.collegeId, courseId: course.id, startYear: batch.startYear, endYear: batch.endYear },
    update: {},
    select: { id: true },
  });

  // One membership per account, so this is the only place department, course
  // and batch are ever attached to a student. The role is not touched.
  await deps.prisma.collegeMembership.update({
    where: { userId },
    data: { departmentId: course.departmentId, courseId: course.id, batchId: batchRow.id, onboardedAt: membership.onboardedAt ?? new Date() },
  });

  // "People you may know" is ranked by department and batch: recompute it.
  await deps.redis.del(`suggest:users:${userId}`);
  await audit({
    actorType: 'USER',
    actorId: userId,
    action: membership.onboardedAt ? 'campus.academic_details.change' : 'campus.onboarding.complete',
    entityType: 'COLLEGE_MEMBERSHIP',
    entityId: membership.id,
    metadata: { collegeId: membership.collegeId, courseId: course.id, batchId: batchRow.id, yearOfStudy: input.yearOfStudy },
    meta,
  });

  return (await campusMembership(userId))!;
}

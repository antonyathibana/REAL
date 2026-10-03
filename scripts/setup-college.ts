/**
 * Configure the campus beta: the pilot college, the email domain that proves
 * membership, and the academic structure students pick during onboarding.
 *
 *   npm run college:setup
 *   npm run college:setup -- --domain college.ac.in
 *   npm run college:setup -- --name "Another College" --short-name AC --slug another-college \
 *                            --domain another.ac.in --city "City" --state "State"
 *
 * Data-driven on purpose: nothing in the application hardcodes a college, a
 * domain or a department. Adding a second college later is another row here,
 * not a code change.
 *
 * Idempotent. Re-running updates names and the verified-domain list and leaves
 * every account, post and membership untouched.
 *
 * The campus beta is ONE college. The feed, search and discovery are not yet
 * partitioned by college, so this script refuses to open registration for a
 * second one: students of two colleges would see each other's posts.
 *
 * BEFORE A REAL LAUNCH, check three things below, which are placeholders:
 *   - the email domain must be the one the college actually issues to students
 *     (`--domain`); the default is the college's public website domain;
 *   - the departments and courses must be the college's real catalogue;
 *   - the college must know its students are being verified this way.
 */
import { getPrisma, disconnectPrisma } from '@app/database';

/**
 * The pilot college for the campus beta. The academic structure below is a
 * PLACEHOLDER — plausible names, not the college's published catalogue — and
 * must be replaced with the real one before students are invited.
 */
const PILOT = {
  name: 'Sri Krishna Arts and Science College',
  shortName: 'SKASC',
  slug: 'skasc',
  city: 'Coimbatore',
  state: 'Tamil Nadu',
  /** Lower-case, no scheme, no trailing dot — the way a mail host is stored. */
  defaultDomain: 'skasc.ac.in',
  departments: [
    {
      name: 'Computer Science',
      courses: [
        { name: 'BSc Computer Science', durationYears: 3 },
        { name: 'MSc Computer Science', durationYears: 2 },
      ],
    },
    {
      name: 'Electronics',
      courses: [
        { name: 'BSc Electronics', durationYears: 3 },
        { name: 'MSc Electronics', durationYears: 2 },
      ],
    },
    { name: 'Commerce', courses: [{ name: 'BCom Commerce', durationYears: 3 }] },
    { name: 'Science', courses: [{ name: 'BSc Physics', durationYears: 3 }] },
    { name: 'Management', courses: [{ name: 'BBA Management', durationYears: 3 }] },
  ],
} as const;

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

/** Lower-case, trimmed, no leading `@`, no scheme, no trailing dot. */
function normalizeDomain(raw: string): string {
  const value = raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^@+/, '')
    .split('/')[0]!
    .replace(/\.+$/, '');
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(value)) {
    throw new Error(`"${raw}" is not a usable email domain (expected something like college.ac.in)`);
  }
  return value;
}

async function main() {
  const domain = normalizeDomain(arg('domain', PILOT.defaultDomain));
  const name = arg('name', PILOT.name);
  const shortName = arg('short-name', PILOT.shortName);
  const slug = arg('slug', PILOT.slug);
  const city = arg('city', PILOT.city);
  const state = arg('state', PILOT.state);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw new Error(`"${slug}" is not a usable slug (lower-case letters, digits and hyphens)`);

  const prisma = getPrisma();
  try {
    // One college at a time: see the note at the top of this file.
    const alreadyOpen = await prisma.college.findFirst({ where: { registrationOpen: true, slug: { not: slug } }, select: { name: true, slug: true } });
    if (alreadyOpen) {
      throw new Error(
        `${alreadyOpen.name} (${alreadyOpen.slug}) is already open for sign-up, and the campus beta is one college. ` +
          'Close it first (set colleges.registration_open to false) or re-run with its --slug.',
      );
    }
    const claimed = await prisma.collegeDomain.findUnique({ where: { domain }, select: { college: { select: { slug: true, name: true } } } });
    if (claimed && claimed.college.slug !== slug) throw new Error(`${domain} already belongs to ${claimed.college.name}. A domain proves membership of exactly one college.`);

    const college = await prisma.college.upsert({
      where: { slug },
      create: {
        name,
        shortName,
        slug,
        city,
        state,
        // Exactly one college accepts sign-ups during the campus beta.
        registrationOpen: true,
        status: 'ACTIVE',
      },
      update: { name, shortName, city, state, registrationOpen: true, status: 'ACTIVE' },
      select: { id: true, slug: true },
    });

    const collegeDomain = await prisma.collegeDomain.upsert({
      where: { domain },
      create: { collegeId: college.id, domain, verifiedAt: new Date() },
      // Already this college's (checked above): make sure it is verified.
      update: { verifiedAt: new Date() },
      select: { id: true, domain: true },
    });

    let departments = 0;
    let courses = 0;
    for (const department of PILOT.departments) {
      const row = await prisma.department.upsert({
        where: { collegeId_name: { collegeId: college.id, name: department.name } },
        create: { collegeId: college.id, name: department.name },
        update: { isActive: true },
        select: { id: true },
      });
      departments += 1;
      for (const course of department.courses) {
        await prisma.course.upsert({
          where: { departmentId_name: { departmentId: row.id, name: course.name } },
          create: { collegeId: college.id, departmentId: row.id, name: course.name, durationYears: course.durationYears },
          update: { durationYears: course.durationYears, isActive: true },
        });
        courses += 1;
      }
    }

    console.log('[college] campus beta configured');
    console.log(`  college   ${name} (${college.slug})`);
    console.log(`  domain    ${collegeDomain.domain} — verified, registration open`);
    console.log(`  location  ${city}, ${state}`);
    console.log(`  catalogue ${departments} departments, ${courses} courses`);
  } finally {
    await disconnectPrisma();
  }
}

main().catch((err) => {
  console.error('[college] setup failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});

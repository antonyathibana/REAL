-- Colleges, verified email domains, departments, courses, batches, campus
-- membership and college-email sign-up.
--
-- The table definitions below are what Prisma generates for the schema. The
-- CHECK constraints at the end are written by hand (Prisma cannot express
-- them) and are part of the design: together with the composite foreign keys
-- they make it impossible to store a membership whose department, course or
-- batch belongs to another college, even if application code were wrong.

-- CreateEnum
CREATE TYPE "CollegeStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "CollegeRole" AS ENUM ('STUDENT', 'MODERATOR', 'COLLEGE_ADMIN');

-- AlterTable
ALTER TABLE "user_privacy" ADD COLUMN     "show_academic_info" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "colleges" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "short_name" TEXT,
    "slug" TEXT NOT NULL,
    "city" TEXT,
    "state" TEXT,
    "status" "CollegeStatus" NOT NULL DEFAULT 'ACTIVE',
    "registration_open" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "colleges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "college_domains" (
    "id" UUID NOT NULL,
    "college_id" UUID NOT NULL,
    "domain" TEXT NOT NULL,
    "verified_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "college_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "departments" (
    "id" UUID NOT NULL,
    "college_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courses" (
    "id" UUID NOT NULL,
    "college_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "duration_years" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "courses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "batches" (
    "id" UUID NOT NULL,
    "college_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "start_year" INTEGER NOT NULL,
    "end_year" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "college_memberships" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "college_id" UUID NOT NULL,
    "role" "CollegeRole" NOT NULL DEFAULT 'STUDENT',
    "verified_domain" TEXT NOT NULL,
    "verified_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "department_id" UUID,
    "course_id" UUID,
    "batch_id" UUID,
    "onboarded_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "college_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "college_signups" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "college_id" UUID NOT NULL,
    "code_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "verified_at" TIMESTAMP(3),
    "ticket_hash" TEXT,
    "ticket_expires_at" TIMESTAMP(3),
    "consumed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "college_signups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "colleges_name_key" ON "colleges"("name");

-- CreateIndex
CREATE UNIQUE INDEX "colleges_slug_key" ON "colleges"("slug");

-- CreateIndex
CREATE INDEX "colleges_registration_open_status_idx" ON "colleges"("registration_open", "status");

-- CreateIndex
CREATE UNIQUE INDEX "college_domains_domain_key" ON "college_domains"("domain");

-- CreateIndex
CREATE INDEX "college_domains_college_id_idx" ON "college_domains"("college_id");

-- CreateIndex
CREATE UNIQUE INDEX "departments_college_id_name_key" ON "departments"("college_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "departments_id_college_id_key" ON "departments"("id", "college_id");

-- CreateIndex
CREATE INDEX "courses_college_id_idx" ON "courses"("college_id");

-- CreateIndex
CREATE UNIQUE INDEX "courses_department_id_name_key" ON "courses"("department_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "courses_id_department_id_key" ON "courses"("id", "department_id");

-- CreateIndex
CREATE UNIQUE INDEX "courses_id_college_id_key" ON "courses"("id", "college_id");

-- CreateIndex
CREATE INDEX "batches_college_id_idx" ON "batches"("college_id");

-- CreateIndex
CREATE UNIQUE INDEX "batches_course_id_start_year_key" ON "batches"("course_id", "start_year");

-- CreateIndex
CREATE UNIQUE INDEX "batches_id_course_id_key" ON "batches"("id", "course_id");

-- CreateIndex
CREATE UNIQUE INDEX "college_memberships_user_id_key" ON "college_memberships"("user_id");

-- CreateIndex
CREATE INDEX "college_memberships_college_id_department_id_idx" ON "college_memberships"("college_id", "department_id");

-- CreateIndex
CREATE INDEX "college_memberships_batch_id_idx" ON "college_memberships"("batch_id");

-- CreateIndex
CREATE UNIQUE INDEX "college_signups_ticket_hash_key" ON "college_signups"("ticket_hash");

-- CreateIndex
CREATE INDEX "college_signups_email_created_at_idx" ON "college_signups"("email", "created_at" DESC);

-- CreateIndex
CREATE INDEX "college_signups_expires_at_idx" ON "college_signups"("expires_at");

-- AddForeignKey
ALTER TABLE "college_domains" ADD CONSTRAINT "college_domains_college_id_fkey" FOREIGN KEY ("college_id") REFERENCES "colleges"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_college_id_fkey" FOREIGN KEY ("college_id") REFERENCES "colleges"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courses" ADD CONSTRAINT "courses_college_id_fkey" FOREIGN KEY ("college_id") REFERENCES "colleges"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courses" ADD CONSTRAINT "courses_department_id_college_id_fkey" FOREIGN KEY ("department_id", "college_id") REFERENCES "departments"("id", "college_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batches" ADD CONSTRAINT "batches_college_id_fkey" FOREIGN KEY ("college_id") REFERENCES "colleges"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batches" ADD CONSTRAINT "batches_course_id_college_id_fkey" FOREIGN KEY ("course_id", "college_id") REFERENCES "courses"("id", "college_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "college_memberships" ADD CONSTRAINT "college_memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "college_memberships" ADD CONSTRAINT "college_memberships_college_id_fkey" FOREIGN KEY ("college_id") REFERENCES "colleges"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "college_memberships" ADD CONSTRAINT "college_memberships_department_id_college_id_fkey" FOREIGN KEY ("department_id", "college_id") REFERENCES "departments"("id", "college_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "college_memberships" ADD CONSTRAINT "college_memberships_course_id_department_id_fkey" FOREIGN KEY ("course_id", "department_id") REFERENCES "courses"("id", "department_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "college_memberships" ADD CONSTRAINT "college_memberships_batch_id_course_id_fkey" FOREIGN KEY ("batch_id", "course_id") REFERENCES "batches"("id", "course_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "college_signups" ADD CONSTRAINT "college_signups_college_id_fkey" FOREIGN KEY ("college_id") REFERENCES "colleges"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written integrity rules
-- ---------------------------------------------------------------------------

-- Domains are compared case-insensitively by always storing them lower-cased.
ALTER TABLE "college_domains" ADD CONSTRAINT "college_domains_domain_format"
  CHECK ("domain" = lower("domain") AND "domain" ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$');

ALTER TABLE "courses" ADD CONSTRAINT "courses_duration_years_range"
  CHECK ("duration_years" BETWEEN 1 AND 8);

ALTER TABLE "batches" ADD CONSTRAINT "batches_years_order"
  CHECK ("start_year" BETWEEN 2000 AND 2100 AND "end_year" > "start_year");

-- A composite foreign key is not checked while any of its columns is NULL, so
-- the chain department -> course -> batch must not have gaps: without this a
-- row could name a course with no department and escape the same-college rule.
ALTER TABLE "college_memberships" ADD CONSTRAINT "college_memberships_academic_chain"
  CHECK (("course_id" IS NULL OR "department_id" IS NOT NULL) AND ("batch_id" IS NULL OR "course_id" IS NOT NULL));

-- "Onboarded" means department, course and batch are all recorded.
ALTER TABLE "college_memberships" ADD CONSTRAINT "college_memberships_onboarded_complete"
  CHECK ("onboarded_at" IS NULL OR ("department_id" IS NOT NULL AND "course_id" IS NOT NULL AND "batch_id" IS NOT NULL));

ALTER TABLE "college_signups" ADD CONSTRAINT "college_signups_email_lower"
  CHECK ("email" = lower("email"));

-- Adds the HELD content status: content hidden by automated checks or mass
-- reports until a human moderator reviews it. Forward-only and non-destructive.
ALTER TYPE "ContentStatus" ADD VALUE IF NOT EXISTS 'HELD' BEFORE 'REMOVED';

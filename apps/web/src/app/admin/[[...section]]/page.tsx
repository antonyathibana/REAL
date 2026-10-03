'use client';

import { FileQuestion } from 'lucide-react';
import { Suspense, use } from 'react';
import { AnalyticsSection, MessagesSection, OverviewSection, SystemSection } from '@/components/admin/insights';
import {
  AuditSection,
  ConfigSection,
  ContentSection,
  HashtagsSection,
  ReportsSection,
  StaffSection,
  SuspensionsSection,
  UsersSection,
  VerificationSection,
} from '@/components/admin/manage';
import { ModerationSection } from '@/components/admin/moderation';
import { ADMIN_SECTIONS, useAdminIdentity } from '@/components/admin/nav';
import { EmptyState } from '@/components/ui';

function Section({ slug }: { slug: string }) {
  switch (slug) {
    case '':
      return <OverviewSection />;
    case 'users':
      return <UsersSection />;
    case 'verification':
      return <VerificationSection />;
    case 'posts':
      return <ContentSection key="posts" kind="posts" />;
    case 'comments':
      return <ContentSection key="comments" kind="comments" />;
    case 'reports':
      return <ReportsSection />;
    case 'moderation':
      return <ModerationSection />;
    case 'suspensions':
      return <SuspensionsSection />;
    case 'messages':
      return <MessagesSection />;
    case 'analytics':
      return <AnalyticsSection />;
    case 'hashtags':
      return <HashtagsSection />;
    case 'system':
      return <SystemSection />;
    case 'audit':
      return <AuditSection />;
    case 'config':
      return <ConfigSection />;
    case 'staff':
      return <StaffSection />;
    default:
      return <EmptyState icon={FileQuestion} title="Section not found" />;
  }
}

export default function AdminPage({ params }: { params: Promise<{ section?: string[] }> }) {
  const { section } = use(params);
  const slug = section?.[0] ?? '';
  const identity = useAdminIdentity().data;
  const meta = ADMIN_SECTIONS.find((s) => s.slug === slug);

  // Hide sections the role cannot use. The API enforces this regardless.
  if (meta && identity && !identity.permissions.includes(meta.permission)) {
    return <EmptyState icon={FileQuestion} title="Not available for your role" description="Ask a super admin if you need access to this section." />;
  }
  return (
    <Suspense>
      <Section slug={slug} />
    </Suspense>
  );
}

import type { Metadata } from 'next';
import { brand } from '@app/config/brand';
import { legalVersions } from '@app/config/limits';
import { LegalPage } from '@/components/legal';

export const metadata: Metadata = { title: 'Terms of Service' };

export default function TermsPage() {
  return (
    <LegalPage title="Terms of Service" updated={legalVersions.terms}>
      <section>
        <h2>Who can use {brand.name}</h2>
        <ul>
          <li>{brand.name} is for students of participating colleges. You join with your own official college email address.</li>
          <li>You must be {brand.social.minimumAge} or older to create an account.</li>
          <li>One student, one account. Do not create an account for someone else or use someone else’s college email address.</li>
          <li>You are responsible for your account and for keeping your password safe.</li>
        </ul>
      </section>

      <section>
        <h2>Community rules</h2>
        <p>Do not use {brand.name} to post or send:</p>
        <ul>
          <li>spam, scams or fraud, including requests for other people’s passwords or one-time codes;</li>
          <li>harassment, threats or hate directed at people or groups;</li>
          <li>sexual content involving minors, or non-consensual intimate content;</li>
          <li>content that impersonates another person or organisation;</li>
          <li>content that infringes someone else’s copyright or other rights.</li>
        </ul>
      </section>

      <section>
        <h2>Moderation</h2>
        <p>
          You can report content and accounts. Reports are reviewed by people, assisted by automated checks. Depending on the violation we may warn you, remove content, restrict
          features, or suspend or ban an account. You will be notified when action is taken against your account.
        </p>
      </section>

      <section>
        <h2>Your content</h2>
        <p>
          You own what you post. You give {brand.name} permission to store, display and distribute it to the audience you choose, so the service can work. You can delete your content
          or your account at any time.
        </p>
      </section>

      <section>
        <h2>What “verified” means</h2>
        <p>
          Every account on {brand.name} was created by someone who confirmed a code sent to an email address at their college. That shows they had access to that college mailbox
          when they joined. It is not an endorsement of what the account says, and {brand.name} is not operated by or affiliated with any college unless we say so.
        </p>
      </section>

      <section>
        <h2>Paid features</h2>
        <p>{brand.name} does not currently sell anything. If paid features are introduced, their terms will be presented before you buy.</p>
      </section>
    </LegalPage>
  );
}

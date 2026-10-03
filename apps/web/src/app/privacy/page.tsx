import type { Metadata } from 'next';
import { brand } from '@app/config/brand';
import { campusConfig, legalVersions } from '@app/config/limits';
import { LegalPage } from '@/components/legal';

export const metadata: Metadata = { title: 'Privacy Policy' };

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" updated={legalVersions.privacy}>
      <section>
        <h2>The short version</h2>
        <p>
          {brand.name} is a network for verified college students. We collect what is needed to confirm you are a student of your college and to run the service, we keep it
          only as long as needed, and we give you control over it. What you post is visible to signed-in students, not to the public internet.
        </p>
      </section>

      <section>
        <h2>What we collect, and why</h2>
        <ul>
          <li>
            <strong>Your college email address</strong> — to confirm that you are a student of your college, and to sign you in and reach you about your account. It is{' '}
            <strong>never shown on your profile or to other students</strong>, and it is not used to build your username.
          </li>
          <li>
            <strong>Your college</strong> — worked out from the domain of that email address. You cannot choose it and neither can anyone else.
          </li>
          <li>
            <strong>Department, course and year</strong> — which you choose when you join, so we can show you your classmates and your department. Students of your college can
            see these on your profile unless you hide them in Settings → Privacy.
          </li>
          <li>
            <strong>Your name, username and password</strong> — your name and username appear on your profile. Your password is stored only as a one-way hash.
          </li>
          <li>
            <strong>What you share</strong> — posts, comments, messages, media, and the people and topics you follow.
          </li>
          <li>
            <strong>Security information</strong> — sign-in times, IP address and browser type for your sessions, so you can review your devices and we can detect misuse.
          </li>
          <li>
            <strong>Product analytics</strong> — counts of actions such as “post created” or “follow”, linked to your account id. We do not record IP addresses, message content or
            contact details in analytics.
          </li>
        </ul>
        <p>We do not ask for a government ID, a student ID card or a phone number to join.</p>
      </section>

      <section>
        <h2>The sign-up code</h2>
        <p>
          When you sign up we email a six-digit code to your college address. We keep only a one-way keyed hash of that code, never the code itself. It expires after{' '}
          {campusConfig.signup.codeTtlMinutes} minutes, works once, and stops working after {campusConfig.signup.maxAttempts} wrong attempts. Your account is created only after
          the code is confirmed.
        </p>
      </section>

      <section>
        <h2>Who can see what</h2>
        <ul>
          <li>Profiles and posts are visible to signed-in students. Nothing is published to search engines or shown to people who are not signed in.</li>
          <li>Your college, department, course and year are shown only to students of your own college.</li>
          <li>Your email address is visible only to you.</li>
        </ul>
      </section>

      <section>
        <h2>Your choices and rights</h2>
        <ul>
          <li>Hide your department, course and year from other students.</li>
          <li>Make your account private, hide like counts and follower lists, and control who can message, mention or comment.</li>
          <li>Turn off activity status and read receipts.</li>
          <li>Opt out of search and “people you may know”.</li>
          <li>Block, mute or report any account.</li>
          <li>Download a copy of your data from Settings.</li>
          <li>Delete your account from Settings. After a short grace period your data is permanently erased.</li>
        </ul>
      </section>

      <section>
        <h2>Messages</h2>
        <p>
          Messages are stored so they can be delivered to the people in the conversation. Our staff tools cannot browse conversations. A message is only seen by a moderator if a
          participant reports it.
        </p>
      </section>

      <section>
        <h2>How long we keep things</h2>
        <ul>
          <li>A sign-up that is not finished is deleted, with the email address it was for, within two days.</li>
          <li>Deleted posts and comments are permanently removed after a short retention period.</li>
          <li>Sign-in history and raw analytics events are deleted after fixed retention periods.</li>
          <li>Records of moderation decisions are kept to enforce our rules and meet legal obligations.</li>
        </ul>
      </section>

      <section>
        <h2>Sharing</h2>
        <p>
          We do not sell personal data, and we do not share it with your college. We share data with service providers that run the platform for us (hosting, storage and email
          delivery), only as needed for them to provide that service, and when the law requires it.
        </p>
      </section>
    </LegalPage>
  );
}

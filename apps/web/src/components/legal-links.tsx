import Link from 'next/link';
import { brand } from '@app/config/brand';

/** Privacy · Terms · Contact — the only navigation a signed-out page carries. */
export function LegalLinks() {
  return (
    <footer className="px-4 pb-6 text-center text-sm text-fg-muted">
      <nav aria-label="Legal" className="flex items-center justify-center gap-2.5">
        <Link href="/privacy" className="rounded transition-colors hover:text-fg">
          Privacy
        </Link>
        <span aria-hidden="true">·</span>
        <Link href="/terms" className="rounded transition-colors hover:text-fg">
          Terms
        </Link>
        <span aria-hidden="true">·</span>
        <a href={`mailto:${brand.supportEmail}`} className="rounded transition-colors hover:text-fg">
          Contact
        </a>
      </nav>
    </footer>
  );
}

'use client';
// Wraps the portal in the Ledger Green theme (app/contractor/ledger.css).
// Print views keep their own black-on-white layout.
import { usePathname } from 'next/navigation';
import { Manrope } from 'next/font/google';

const manrope = Manrope({ subsets: ['latin'], weight: ['400', '500', '600', '700', '800'], variable: '--font-manrope', display: 'swap' });

export default function LedgerShell({ children }) {
  const path = usePathname() || '';
  if (path.endsWith('/print')) return children;
  return <div className={`ledger ${manrope.variable}`}>{children}</div>;
}

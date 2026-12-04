'use client';
// Bottom tab bar for the subcontractor portal on phones (Ledger Green look).
// Hidden on the login page and the print view; desktop keeps the page
// headers' own links.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLang } from '@/app/contractor/components/LangProvider';

const ICONS = {
  home: <path d="M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z" />,
  invoices: <><path d="M6 2h9l5 5v15H6z" /><path d="M14 2v6h6" /></>,
  expenses: <><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /></>,
  taxes: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  profile: <><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 5-6 8-6s6.5 2 8 6" /></>,
};

const TABS = [
  { href: '/contractor/dashboard', label: 'Home', icon: 'home' },
  { href: '/contractor/invoices', label: 'Invoices', icon: 'invoices' },
  { href: '/contractor/tax-records', label: 'Expenses', icon: 'expenses' },
  { href: '/contractor/tax-report', label: 'Taxes', icon: 'taxes' },
  { href: '/contractor/settings', label: 'Profile', icon: 'profile' },
];

export default function ContractorNav() {
  const path = usePathname() || '';
  const { t } = useLang();
  if (path === '/contractor' || path === '/contractor/welcome' || path.endsWith('/print')) return null;
  return (
    <nav aria-label="Main" className="md:hidden fixed bottom-0 inset-x-0 z-40 no-print"
      style={{ background: '#FFFFFF', borderTop: '1px solid #E3EAE6', paddingBottom: 'env(safe-area-inset-bottom)', boxShadow: '0 -4px 16px rgba(19,32,27,0.04)' }}>
      <ul className="grid grid-cols-5">
        {TABS.map((tab) => {
          const active = path === tab.href || path.startsWith(tab.href + '/');
          return (
            <li key={tab.href}>
              <Link href={tab.href} aria-current={active ? 'page' : undefined}
                className="flex flex-col items-center justify-center pt-2.5 pb-2 text-[11px]"
                style={{ color: active ? '#0E7A4F' : '#5E6B65', fontWeight: active ? 800 : 600 }}>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth={active ? 2.1 : 1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {ICONS[tab.icon]}
                </svg>
                <span className="mt-1">{t(tab.label)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

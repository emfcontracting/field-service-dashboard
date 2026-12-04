// Subcontractor portal layout: its own installable manifest (start page
// /contractor/dashboard), the bottom tab bar on phones and the Ledger Green theme.
import ContractorNav from './components/ContractorNav';
import { LangProvider } from './components/LangProvider';
import LedgerShell from './components/LedgerShell';
import './ledger.css';

export const metadata = {
  title: 'Contractor Portal',
  manifest: '/contractor-manifest.json',
  appleWebApp: { capable: true, title: 'Contractor', statusBarStyle: 'black-translucent' },
};

export default function ContractorLayout({ children }) {
  return (
    <LangProvider>
      <LedgerShell>
        <div className="pb-20 md:pb-0">{children}</div>
        <ContractorNav />
      </LedgerShell>
    </LangProvider>
  );
}

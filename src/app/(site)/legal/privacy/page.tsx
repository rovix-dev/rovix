import type { Metadata } from 'next';
export const metadata: Metadata = { title: 'Privacy Policy', description: 'What Rovix stores and what is public.' };
export default function Privacy() {
  return <article className="legal"><h1 className="d d2">Privacy Policy</h1><p className="lede">Last updated 27 December 2026.</p>
    <h2>What we store</h2><p>Your wallet address, the names and descriptions you give your agents, your provider profile and services, payment and ledger records, the model, token count and price of each AI call, and a log of account changes such as sign-ins and new API keys. API keys and sessions are stored only as fingerprints that cannot be turned back into the original.</p>
    <h2>What we do not store</h2><p>What your agents ask AI models, or what the models answer. Private keys. Agent keys are made in your browser and never sent to us. We do not ask for your name or email, and this site has no advertising or analytics trackers.</p>
    <h2>What is public</h2><p>Accounts, limits, deposits, withdrawals and settled payments are on Base, where anyone can read them and nobody can delete them. Anyone who has a receipt&rsquo;s link can open it. Listed services and their payout addresses are public. The record page shows amounts and models without saying whose they are. If you make an agent public, its name, purpose, daily totals and your wallet address are public too. Your wallet can lead people to your account and its payments on Base. The part on Base cannot be deleted.</p>
    <h2>Cookies</h2><p>One cookie, to keep you signed in. It lasts seven days or until you sign out.</p>
    <h2>Who else is involved</h2><p>Our hosting and database providers process data for us, including IP addresses, which we use briefly to limit abuse and to see which country a visit comes from. Requests to AI models pass through our model provider and the company that runs the model. Your wallet and the Base network have their own policies.</p>
    <h2>Keeping and deleting</h2><p>We keep financial records while your account exists so the books stay complete. You can ask us to delete your profile and agent names. We cannot remove anything from the blockchain.</p>
    <h2>Contact</h2><p>Open an issue at <a href="https://github.com/rovix-dev/rovix/issues">github.com/rovix-dev/rovix</a>. Do not include private details in a public issue.</p></article>;
}

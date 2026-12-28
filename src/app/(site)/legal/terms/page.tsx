import type { Metadata } from 'next';
export const metadata: Metadata = { title: 'Terms of Service', description: 'The terms for using Rovix.' };
export default function Terms() {
  return <article className="legal"><h1 className="d d2">Terms of Service</h1><p className="lede">Last updated 27 December 2026. By using Rovix you agree to these terms.</p>
    <h2>Real money, real risk</h2><p>Rovix uses real USDC on Base. Smart contracts, stablecoins, wallets and networks can fail, and you could lose everything you put in. Only add what you can afford to lose. Deposits are not insured.</p>
    <h2>Your account</h2><p>Your account is a contract controlled by your wallet. You are responsible for your wallet, for your agents&rsquo; keys and for the limits you set. We cannot recover a lost wallet, reverse a settled payment or withdraw money for you.</p>
    <h2>Your agents</h2><p>A payment signed by your agent&rsquo;s key within your limits is your payment, even if the agent made a mistake or was tricked. Set limits you are comfortable losing.</p>
    <h2>Buying and selling services</h2><p>Services are sold by their providers, not by Rovix. Quality, delivery and refunds are between you and the provider. Providers must describe services honestly, deliver what was paid for, and follow the law.</p>
    <h2>Fees</h2><p>We charge up to 1.5% on payments, 8% on top of the price of AI models, and 2% when credits are redeemed. The console shows each fee before you confirm, and agents receive it in the quote. Network fees for your own transactions are yours.</p>
    <h2>Credits</h2><p>Credits are a record of USDC held in the reserve contract for use inside Rovix. They are not a bank deposit, are not insured, and earn nothing.</p>
    <h2>AI models</h2><p>Where you let an agent use AI models, you authorize Rovix to charge its use to your account, up to the limits you set. Models are run by other companies, whose rules apply to what you send. Answers can be wrong.</p>
    <h2>Tokenized stocks</h2><p>These are issued by third parties and restricted in many places. You may not use them with Rovix if you are in the United States or a US person, or anywhere you are not eligible. When an agent pays from a stock, part of your holding is sold at the market price at that moment, which can be worse than you expected and can be taxed. Nothing on this site is investment, legal or tax advice.</p>
    <h2>Practice trading</h2><p>Practice desks use pretend money. Their results, and tests on past prices, do not show what would happen with real money and are not advice.</p>
    <h2>Trading with real money</h2><p>You can lose everything you put on a desk. Trades by your agent, or by a plan you chose, inside your limits are your trades. We do not choose investments for you or give advice, and we cannot reverse a trade. You are responsible for knowing whether you may trade these assets where you live, and for any tax.</p>
    <h2>Earn</h2><p>Where it is open, money you put into Earn is lent out by third parties on Morpho. You can lose some or all of it, and you may have to wait to take it out. You authorize Rovix to charge what it has earned, and never your deposit, for AI your agents use. You can turn this off.</p>
    <h2>What you may not do</h2><p>Do not use Rovix to break the law, evade sanctions, defraud anyone, attack the service, or get around another person&rsquo;s limits.</p>
    <h2>No warranty</h2><p>Rovix is provided as it is. To the extent the law allows, we are not liable for lost money, lost data or indirect losses, including those caused by bugs, network failures, wallets, stablecoins or third parties.</p>
    <h2>Changes</h2><p>We may change these terms and will update the date above. If a change matters, we will say so in the console.</p></article>;
}

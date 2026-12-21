// Deploys the Rovix protocol in one transaction. The website's /setup page does the same from a wallet.
//   DEPLOYER_KEY=0x... ROVIX_OPERATOR_ADDRESS=0x... npm run contracts:deploy
import { createPublicClient, createWalletClient, http, isAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base, baseSepolia } from 'viem/chains';
const { RovixProtocolAbi } = await import('../contracts/abi/index.ts');
const { RovixProtocolBytecode } = await import('../contracts/abi/bytecode.ts');
const USDC = { 8453: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 84532: '0x036CbD53842c5426634e7929541eC2318f3dCF7e' };
const id = Number(process.env.NEXT_PUBLIC_ROVIX_CHAIN ?? 84532), chain = { 8453: base, 84532: baseSepolia }[id];
const stop = (m) => { console.error(m); process.exit(1); };
if (!chain) stop('NEXT_PUBLIC_ROVIX_CHAIN must be 84532 (Base Sepolia) or 8453 (Base).');
if (id === 8453 && process.env.ROVIX_AUDITED !== 'yes') stop('These contracts have not had an independent security review. Do not hold real money in them yet.\nOnce they have been reviewed, set ROVIX_AUDITED=yes to deploy to Base.');
if (!process.env.DEPLOYER_KEY) stop('Set DEPLOYER_KEY to the key that will deploy and administer the protocol.');
const account = privateKeyToAccount(process.env.DEPLOYER_KEY), operator = process.env.ROVIX_OPERATOR_ADDRESS;
if (!operator || !isAddress(operator)) stop('Set ROVIX_OPERATOR_ADDRESS to the address of ROVIX_OPERATOR_KEY.');
if (operator.toLowerCase() === account.address.toLowerCase()) stop('Use a different key for the operator. It lives on a server, and the admin key should not.');
const transport = http(process.env.ROVIX_RPC_URL), pub = createPublicClient({ chain, transport }), wallet = createWalletClient({ account, chain, transport });
const hash = await wallet.deployContract({ abi: RovixProtocolAbi, bytecode: RovixProtocolBytecode, args: [USDC[id], account.address, operator] });
console.log('sent', hash);
const r = await pub.waitForTransactionReceipt({ hash });
if (r.status !== 'success') stop('The deployment failed.');
console.log(`\nDeployed to ${chain.name}. Add this to the website's environment:\n\nNEXT_PUBLIC_ROVIX_CHAIN=${id}\nNEXT_PUBLIC_ROVIX_PROTOCOL=${r.contractAddress}\n`);

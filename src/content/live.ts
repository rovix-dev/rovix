import { EARN, SHARES } from '@/lib/network';

/** Read when the site is built, so a page never says AI models are open before they are. */
/** Earn opens when its contract is on Base. */
export const EARN_ON = EARN.open;
export const MODELS_ON = !!process.env.ROVIX_MODELS_KEY;

/** House Money needs version 2 of the stock contract. */
export const HOUSE_ON: boolean = SHARES.version === 2;

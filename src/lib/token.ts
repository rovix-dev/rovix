/**
 * $ROVIX on Base, read from the chain on 29 December 2026, and what holding it does. The site and
 * the server both read this, so what the site promises is what is charged. Tiers are whole tokens and
 * the payment fee in hundredths of a percent. The fee on AI models goes down by the same share.
 */
export const ROVIX = { chain: 8453, address: '0x3F0cFcc1A9BC963279F9EdF23EBDfe9aE024cCCC', short: '0x3F0c\u2026cCCC' } as const;
export const STANDARD = { bps: 150, aiBps: 800 };
export const TIERS = [{ name: 'Tier 1', tokens: 1_000_000, bps: 100 }, { name: 'Tier 2', tokens: 5_000_000, bps: 50 }, { name: 'Tier 3', tokens: 20_000_000, bps: 25 }];
/** The fee on AI models for someone who pays `bps` on payments, when everyone else pays `standard`. */
export const aiFee = (aiBps: number, bps: number, standard = STANDARD.bps) => (standard ? Math.round((aiBps * bps) / standard) : aiBps);

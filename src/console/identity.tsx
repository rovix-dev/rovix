'use client';
import { parseAbi } from 'viem';
import { call, useAction, useRovix, type Agent } from './state';
import { Busy, Dialog } from './ui';

const abi = parseAbi(['function register(string agentURI) returns (uint256)']);
/** Registers the agent in the ERC-8004 registry from the owner's own wallet, so the name belongs to them and not to Rovix. */
export function MakePublic({ a, onClose }: { a: Agent; onClose(): void }) {
  const { health, tx, refresh } = useRovix(), { busy, error, run } = useAction();
  const go = async () => { if (await run('Confirm in your wallet', async () => { const txHash = await tx({ address: health.registry, abi, functionName: 'register', args: [`${location.origin}/api/v1/identities/${a.id}`] }); await call('POST', `/agents/${a.id}/identity`, { txHash }); await refresh(); }, `${a.name} is public`)) onClose(); };
  return <Dialog title={`Make ${a.name} public`} onClose={onClose}>
    <p>It gets a number in ERC-8004, the public list of agents on Base. After each day it is used, Rovix posts a statement beside it.</p>
    <table className="rows" style={{ marginTop: 20 }}><tbody>
      <tr><th scope="row">Anyone will see</th><td>Its name and purpose, how much it spent each day and on how many calls and payments. Your wallet address too, since you own the name.</td></tr>
      <tr><th scope="row">Good to know</th><td>Statements never say who was paid. But payments are on Base, so someone could trace them from your wallet.</td></tr>
    </tbody></table>
    <p style={{ marginTop: 16 }}>What is posted on Base cannot be taken back.</p>
    {error && <p className="err" role="alert">{error}</p>}
    <div className="row end-row"><button type="button" className="btn blue" disabled={!!busy} onClick={() => void go()}><Busy on={busy} busy="Confirm in your wallet">Make public</Busy></button></div>
  </Dialog>;
}

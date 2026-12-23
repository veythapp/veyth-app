import { ArrowDownToLine, ArrowUpFromLine, Ban, Bot, Coins, Eye, SlidersHorizontal, Snowflake, Sun, KeyRound, LifeBuoy, TriangleAlert } from 'lucide-react';
import { isAddressEqual, zeroAddress, type Address } from 'viem';
import { explorer } from '../chain/config.ts';
import type { Activity, Treasury } from '../chain/treasury.ts';
import { amount, short, when } from './kit.tsx';

export function describe(a: Activity, t?: Treasury): [string, typeof Bot] {
  const x = a.args as Record<string, never>;
  const money = (asset: Address, v: bigint) => {
    const f = t?.assets.find((s) => isAddressEqual(s.address, asset));
    return amount(v, f?.decimals ?? 18, f?.symbol ?? 'units');
  };
  switch (a.name) {
    case 'Deposited': return [`Deposited ${money(x.asset, x.amount)}`, ArrowDownToLine];
    case 'Withdrawn': return [`Withdrew ${money(x.asset, x.amount)} to ${short(x.recipient)}`, ArrowUpFromLine];
    case 'AgentSpent': return [`Agent ${short(x.agent)} paid ${money(x.asset, x.amount)} to ${short(x.recipient)}`, Bot];
    case 'AllowanceSet': return [`${x.created ? 'Created' : 'Changed'} allowance ${Number(x.allowanceId) + 1} for ${short(x.agent)}`, SlidersHorizontal];
    case 'AllowanceRevoked': return [`Revoked allowance ${Number(x.allowanceId) + 1}`, Ban];
    case 'Frozen': return [`Frozen by ${t && isAddressEqual(x.by, t.owner) ? 'the owner' : 'the guardian'}`, Snowflake];
    case 'Unfrozen': return ['Unfrozen by the owner', Sun];
    case 'GuardianSet': return [x.guardian === zeroAddress ? 'Removed the guardian' : `Set ${short(x.guardian)} as guardian`, Eye];
    case 'KeyRotated': return ['Replaced the post-quantum key', KeyRound];
    case 'RecoverySet': return [x.recovery === zeroAddress ? 'Removed recovery' : `Set ${short(x.recovery)} as recovery wallet`, LifeBuoy];
    case 'RecoveryStarted': return [`Recovery started by ${short(x.recovery)}`, TriangleAlert];
    case 'RecoveryCancelled': return ['Recovery cancelled by the owner', LifeBuoy];
    case 'RecoveryFinished': return [`Recovery finished, ${short(x.newOwner)} is the owner`, LifeBuoy];
    case 'AssetAdded': return [`Added token ${short(x.token)}`, Coins];
    default: return [a.name, Coins];
  }
}

export function Feed({ items, treasuries, showTreasury }: { items: Activity[]; treasuries: Treasury[]; showTreasury?: boolean }) {
  if (!items.length) return <p className="muted">Nothing has happened yet.</p>;
  return (
    <ul className="feed">{items.map((a) => {
      const [text, Icon] = describe(a, treasuries.find((t) => t.address === a.treasury));
      const url = explorer('tx', a.tx);
      return <li key={`${a.tx}${a.index}`}><span className="ico"><Icon aria-hidden /></span><div>{url ? <a href={url} target="_blank" rel="noreferrer">{text}</a> : text}{showTreasury && <div className="muted small mono">{short(a.treasury)}</div>}</div><time dateTime={new Date(a.time * 1000).toISOString()}>{when(a.time)}</time></li>;
    })}</ul>
  );
}

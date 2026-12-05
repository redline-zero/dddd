import * as bip39 from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { HDKey } from '@scure/bip32';
import { secp256k1 } from '@noble/curves/secp256k1';
import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { keccak_256 } from '@noble/hashes/sha3';
import { hmac } from '@noble/hashes/hmac';
import { sha512 } from '@noble/hashes/sha512';
import bs58 from 'bs58';

export type AssetSymbol = 'BTC' | 'ETH' | 'BNB' | 'TRX' | 'USDT_TRC20' | 'TON' | 'NOT' | 'SOL';
export type FeeSpeed = 'slow' | 'medium' | 'fast';

export interface WalletAccount {
  id: string;
  name: string;
  kind: 'seed' | 'key' | 'watch';
  secret: string;
  addresses: Record<AssetSymbol, string>;
}

export const ASSET_META: Record<AssetSymbol, {
  name: string;
  network: string;
  explorerAddr: (a: string) => string;
  explorerTx: (h: string) => string;
  stakeApr?: string;
}> = {
  BTC: {
    name: 'Bitcoin',
    network: 'Bitcoin SegWit',
    explorerAddr: (a) => `https://blockstream.info{a}`,
    explorerTx: (h) => `https://blockstream.info{h}`,
  },
  ETH: {
    name: 'Ethereum',
    network: 'ERC-20',
    explorerAddr: (a) => `https://etherscan.io{a}`,
    explorerTx: (h) => `https://etherscan.io{h}`,
    stakeApr: '3.4%',
  },
  BNB: {
    name: 'BNB Chain',
    network: 'BEP-20',
    explorerAddr: (a) => `https://bscscan.com{a}`,
    explorerTx: (h) => `https://bscscan.com{h}`,
    stakeApr: '4.1%',
  },
  TRX: {
    name: 'TRON',
    network: 'TRC-20',
    explorerAddr: (a) => `https://tronscan.org{a}`,
    explorerTx: (h) => `https://tronscan.org{h}`,
    stakeApr: '4.8%',
  },
  USDT_TRC20: {
    name: 'Tether USDT',
    network: 'TRC-20',
    explorerAddr: (a) => `https://tronscan.org{a}`,
    explorerTx: (h) => `https://tronscan.org{h}`,
  },
  TON: {
    name: 'Toncoin',
    network: 'TON',
    explorerAddr: (a) => `https://tonviewer.com{a}`,
    explorerTx: (h) => `https://tonviewer.com{h}`,
    stakeApr: '4.5%',
  },
  NOT: {
    name: 'Notcoin',
    network: 'TON Jetton',
    explorerAddr: (a) => `https://tonviewer.com{a}`,
    explorerTx: (h) => `https://tonviewer.com{h}`,
  },
  SOL: {
    name: 'Solana',
    network: 'Solana',
    explorerAddr: (a) => `https://solscan.io{a}`,
    explorerTx: (h) => `https://solscan.io{h}`,
    stakeApr: '6.8%',
  },
};
// ================= Кодировщики адресов =================

function base58CheckEncode(prefix: Uint8Array, payload: Uint8Array): string {
  const data = new Uint8Array(prefix.length + payload.length);
  data.set(prefix);
  data.set(payload, prefix.length);
  const checksum = sha256(sha256(data)).slice(0, 4);
  const full = new Uint8Array(data.length + 4);
  full.set(data);
  full.set(checksum, data.length);
  return bs58.encode(full);
}

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function bech32Polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((b >> i) & 1) chk ^= GEN[i];
    }
  }
  return chk;
}

function encodeBech32Segwit(hrp: string, witver: number, witprog: Uint8Array): string {
  const data: number[] = [witver];
  let acc = 0;
  let bits = 0;
  for (const byte of witprog) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      data.push((acc >> bits) & 31);
    }
  }
  if (bits > 0) data.push((acc << (5 - bits)) & 31);

  const hrpExpand = [
    ...hrp.split('').map((c) => c.charCodeAt(0) >> 5),
    0,
    ...hrp.split('').map((c) => c.charCodeAt(0) & 31),
  ];
  const polymod = bech32Polymod([...hrpExpand, ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map((p) => (polymod >> (5 * (5 - p))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => BECH32_CHARSET[d]).join('')}`;
}

function toEip55Address(pubUncompressed: Uint8Array): string {
  const pub64 = pubUncompressed.slice(1);
  const hashHex = Array.from(keccak_256(pub64))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(-40);
  const ckHex = Array.from(keccak_256(new TextEncoder().encode(hashHex)))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  let out = '0x';
  for (let i = 0; i < 40; i++) {
    out += parseInt(ckHex[i], 16) >= 8 ? hashHex[i].toUpperCase() : hashHex[i];
  }
  return out;
}

function deriveSlip10Ed25519(seed: Uint8Array, path: number[]): Uint8Array {
  let I = hmac(sha512, new TextEncoder().encode('ed25519 seed'), seed);
  let k = I.slice(0, 32);
  let c = I.slice(32);
  for (const idx of path) {
    const data = new Uint8Array(37);
    data[0] = 0;
    data.set(k, 1);
    new DataView(data.buffer).setUint32(33, idx | 0x80000000, false);
    I = hmac(sha512, c, data);
    k = I.slice(0, 32);
    c = I.slice(32);
  }
  return k;
}

function crc16Xmodem(data: Uint8Array): Uint8Array {
  let crc = 0;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return new Uint8Array([crc >> 8, crc & 0xff]);
}

function buildTonUserFriendlyAddress(edPub: Uint8Array): string {
  const stateHash = sha256(edPub);
  const addrBytes = new Uint8Array(36);
  addrBytes[0] = 0x51;
  addrBytes[1] = 0x00;
  addrBytes.set(stateHash, 2);
  const crc = crc16Xmodem(addrBytes.slice(0, 34));
  addrBytes.set(crc, 34);
  return btoa(String.fromCharCode(...addrBytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

// ================= Основной движок кошелька =================

export function generateMnemonic12(): string {
  return bip39.generateMnemonic(wordlist, 128);
}

export function validateMnemonic(phrase: string): boolean {
  const clean = phrase.trim().toLowerCase().replace(/\s+/g, ' ');
  return bip39.validateMnemonic(clean, wordlist);
}

export function deriveAddresses(kind: 'seed' | 'key' | 'watch', secret: string): Record<AssetSymbol, string> {
  const clean = secret.trim();
  if (kind === 'watch') {
    const empty: Record<AssetSymbol, string> = {
      BTC: '', ETH: '', BNB: '', TRX: '', USDT_TRC20: '', TON: '', NOT: '', SOL: '',
    };
    if (clean.startsWith('bc1') || clean.startsWith('1') || clean.startsWith('3')) empty.BTC = clean;
    else if (clean.startsWith('0x') && clean.length === 42) { empty.ETH = clean; empty.BNB = clean; }
    else if (clean.startsWith('T') && clean.length === 34) { empty.TRX = clean; empty.USDT_TRC20 = clean; }
    else if (clean.startsWith('UQ') || clean.startsWith('EQ')) { empty.TON = clean; empty.NOT = clean; }
    else empty.SOL = clean;
    return empty;
  }

  let btcPriv: Uint8Array;
  let ethPriv: Uint8Array;
  let trxPriv: Uint8Array;
  let solSeed: Uint8Array;
  let tonSeed: Uint8Array;

  if (kind === 'seed') {
    const norm = clean.toLowerCase().replace(/\s+/g, ' ');
    if (!validateMnemonic(norm)) throw new Error('Неверная контрольная сумма сид-фразы BIP-39');
    const seed = bip39.mnemonicToSeedSync(norm);
    const root = HDKey.fromMasterSeed(seed);
    btcPriv = root.derive("m/84'/0'/0'/0/0").privateKey!;
    ethPriv = root.derive("m/44'/60'/0'/0/0").privateKey!;
    trxPriv = root.derive("m/44'/195'/0'/0/0").privateKey!;
    solSeed = deriveSlip10Ed25519(seed, [44, 501, 0, 0]);
    tonSeed = deriveSlip10Ed25519(seed, [44, 607, 0]);
  } else {
    const hex = clean.replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
      throw new Error('Приватный ключ должен содержать 64 HEX-символа');
    }
    const raw = new Uint8Array(hex.match(/.{2}/g)!.map((b) => parseInt(b, 16)));
    btcPriv = ethPriv = trxPriv = solSeed = tonSeed = raw;
  }

  const btcPubComp = secp256k1.getPublicKey(btcPriv, true);
  const btcHash160 = ripemd160(sha256(btcPubComp));
  const btcAddr = encodeBech32Segwit('bc', 0, btcHash160);

  const ethPubUncomp = secp256k1.getPublicKey(ethPriv, false);
  const evmAddr = toEip55Address(ethPubUncomp);

  const trxPubUncomp = secp256k1.getPublicKey(trxPriv, false);
  const trxHash20 = keccak_256(trxPubUncomp.slice(1)).slice(-20);
  const trxAddr = base58CheckEncode(new Uint8Array([0x41]), trxHash20);

  const solPub = ed25519.getPublicKey(solSeed);
  const solAddr = bs58.encode(solPub);

  const tonPub = ed25519.getPublicKey(tonSeed);
  const tonAddr = buildTonUserFriendlyAddress(tonPub);

  return {
    BTC: btcAddr,
    ETH: evmAddr,
    BNB: evmAddr,
    TRX: trxAddr,
    USDT_TRC20: trxAddr,
    TON: tonAddr,
    NOT: tonAddr,
    SOL: solAddr,
  };
}
// ================= Загрузка балансов, цен и расчёт комиссий =================

export async function fetchAllBalances(addrs: Record<AssetSymbol, string>): Promise<Record<AssetSymbol, number>> {
  const res: Record<AssetSymbol, number> = {
    BTC: 0, ETH: 0, BNB: 0, TRX: 0, USDT_TRC20: 0, TON: 0, NOT: 0, SOL: 0,
  };

  await Promise.allSettled([
    (async () => {
      if (!addrs.BTC) return;
      const r = await fetch(`https://mempool.space{addrs.BTC}`).then((x) => x.json());
      const funded = r.chain_stats.funded_txo_sum + r.mempool_stats.funded_txo_sum;
      const spent = r.chain_stats.spent_txo_sum + r.mempool_stats.spent_txo_sum;
      res.BTC = Number(((funded - spent) / 1e8).toFixed(8));
    })(),
    (async () => {
      if (!addrs.ETH) return;
      const ethR = await fetch('https://publicnode.com', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [addrs.ETH, 'latest'] }),
      }).then((x) => x.json());
      res.ETH = Number((parseInt(ethR.result, 16) / 1e18).toFixed(6));

      const bnbR = await fetch('https://binance.org', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [addrs.BNB, 'latest'] }),
      }).then((x) => x.json());
      res.BNB = Number((parseInt(bnbR.result, 16) / 1e18).toFixed(6));
    })(),
    (async () => {
      if (!addrs.TRX) return;
      const r = await fetch(`https://trongrid.io{addrs.TRX}`).then((x) => x.json());
      const acc = r.data?.[0];
      if (acc) {
        res.TRX = Number(((acc.balance || 0) / 1e6).toFixed(4));
        const usdtContract = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
        const trc20 = acc.trc20?.find((t: Record<string, string>) => t[usdtContract]);
        if (trc20) res.USDT_TRC20 = Number((parseInt(trc20[usdtContract], 10) / 1e6).toFixed(2));
      }
    })(),
    (async () => {
      if (!addrs.TON) return;
      const r = await fetch(`https://toncenter.com{addrs.TON}`).then((x) => x.json());
      if (r.ok) res.TON = Number((parseInt(r.result, 10) / 1e9).toFixed(4));
    })(),
    (async () => {
      if (!addrs.SOL) return;
      const r = await fetch('https://solana.com', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [addrs.SOL] }),
      }).then((x) => x.json());
      res.SOL = Number(((r.result?.value || 0) / 1e9).toFixed(6));
    })(),
  ]);

  return res;
}

export async function fetchMarketPrices(): Promise<Record<AssetSymbol, { usd: number; eur: number; rub: number }>> {
  const fallback = {
    BTC: { usd: 96000, eur: 89000, rub: 9400000 },
    ETH: { usd: 3500, eur: 3250, rub: 343000 },
    BNB: { usd: 660, eur: 610, rub: 64600 },
    TRX: { usd: 0.26, eur: 0.24, rub: 25.5 },
    USDT_TRC20: { usd: 1, eur: 0.92, rub: 98 },
    TON: { usd: 6.4, eur: 5.9, rub: 627 },
    NOT: { usd: 0.0085, eur: 0.0078, rub: 0.83 },
    SOL: { usd: 215, eur: 199, rub: 21000 },
  };
  try {
    const ids = 'bitcoin,ethereum,binancecoin,tron,tether,the-open-network,notcoin,solana';
    const r = await fetch(`https://coingecko.com{ids}&vs_currencies=usd,eur,rub`).then((x) => x.json());
    return {
      BTC: r.bitcoin || fallback.BTC,
      ETH: r.ethereum || fallback.ETH,
      BNB: r.binancecoin || fallback.BNB,
      TRX: r.tron || fallback.TRX,
      USDT_TRC20: r.tether || fallback.USDT_TRC20,
      TON: r['the-open-network'] || fallback.TON,
      NOT: r.notcoin || fallback.NOT,
      SOL: r.solana || fallback.SOL,
    };
  } catch {
    return fallback;
  }
}

export function estimateNetworkFee(asset: AssetSymbol, speed: FeeSpeed): string {
  const mult = speed === 'slow' ? 0.75 : speed === 'fast' ? 1.45 : 1.0;
  const base: Record<AssetSymbol, [number, string]> = {
    BTC: [0.000028, 'BTC'],
    ETH: [0.00065, 'ETH'],
    BNB: [0.00012, 'BNB'],
    TRX: [1.1, 'TRX'],
    USDT_TRC20: [13.5, 'TRX (энергия)'],
    TON: [0.0055, 'TON'],
    NOT: [0.045, 'TON'],
    SOL: [0.000005, 'SOL'],
  };
  const [val, unit] = base[asset];
  return `~${(val * mult).toFixed(6).replace(/\.?0+$/, '')} ${unit}`;
}

import { mnemonicToSeedSync } from '@scure/bip39';
import { HDKey } from '@scure/bip32';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha256.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha512.js';
import * as btc from '@scure/btc-signer';
import { ethers } from 'ethers';
import bs58 from 'bs58';
import { AssetSymbol, FeeSpeed, WalletAccount } from './walletEngine';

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

function getKeys(account: WalletAccount) {
  if (account.kind === 'watch') {
    throw new Error('Режим просмотра: у этого аккаунта нет приватного ключа');
  }
  if (account.kind === 'seed') {
    const seed = mnemonicToSeedSync(account.secret.trim().toLowerCase());
    const root = HDKey.fromMasterSeed(seed);
    return {
      btcPriv: root.derive("m/84'/0'/0'/0/0").privateKey!,
      ethPriv: root.derive("m/44'/60'/0'/0/0").privateKey!,
      trxPriv: root.derive("m/44'/195'/0'/0/0").privateKey!,
      solSeed: deriveSlip10Ed25519(seed, [44, 501, 0, 0]),
      tonSeed: deriveSlip10Ed25519(seed, [44, 607, 0]),
    };
  }
  const hex = account.secret.trim().replace(/^0x/i, '');
  const raw = new Uint8Array(hex.match(/.{2}/g)!.map((b) => parseInt(b, 16)));
  return { btcPriv: raw, ethPriv: raw, trxPriv: raw, solSeed: raw, tonSeed: raw };
}

const bytesToHex = (b: Uint8Array) => Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');
const hexToBytes = (h: string) => new Uint8Array(h.replace(/^0x/i, '').match(/.{2}/g)!.map((b) => parseInt(b, 16)));

export async function broadcastTransaction(
  account: WalletAccount,
  asset: AssetSymbol,
  toAddress: string,
  amountStr: string,
  speed: FeeSpeed
): Promise<string> {
  const keys = getKeys(account);
  const to = toAddress.trim();
  const amount = Number(amountStr);
  if (!(amount > 0)) throw new Error('Сумма должна быть больше 0');

  const speedMult = speed === 'slow' ? 0.85 : speed === 'fast' ? 1.35 : 1.0;

  // ================= 1. ETHEREUM & BNB CHAIN (EVM) =================
  if (asset === 'ETH' || asset === 'BNB') {
    const rpc = asset === 'ETH' ? 'https://publicnode.com' : 'https://binance.org';
    const provider = new ethers.JsonRpcProvider(rpc);
    const wallet = new ethers.Wallet('0x' + bytesToHex(keys.ethPriv), provider);
    const feeData = await provider.getFeeData();
    const baseGasPrice = feeData.gasPrice ?? ethers.parseUnits('5', 'gwei');
    const adjustedGas = BigInt(Math.floor(Number(baseGasPrice) * speedMult));

    const tx = await wallet.sendTransaction({
      to,
      value: ethers.parseEther(amountStr),
      gasLimit: 21000n,
      gasPrice: adjustedGas,
    });
    return tx.hash;
  }

  // ================= 2. BITCOIN NATIVE SEGWIT (bc1q...) =================
  if (asset === 'BTC') {
    const fromAddr = account.addresses.BTC;
    const utxos = await fetch(`https://mempool.space{fromAddr}/utxo`).then((r) => r.json());
    if (!Array.isArray(utxos) || utxos.length === 0) {
      throw new Error('Нет подтверждённых входов (UTXO) на балансе BTC');
    }

    const feesRec = await fetch('https://mempool.space').then((r) => r.json());
    const satPerVb = speed === 'slow' ? feesRec.hourFee : speed === 'fast' ? feesRec.fastestFee : feesRec.halfHourFee;

    const sendSats = BigInt(Math.round(amount * 1e8));
    const p2wpkh = btc.p2wpkh(secp256k1.getPublicKey(keys.btcPriv, true));
    const tx = new btc.Transaction();

    let totalIn = 0n;
    let inputsCount = 0;
    for (const u of utxos) {
      tx.addInput({
        txid: u.txid,
        index: u.vout,
        witnessUtxo: { script: p2wpkh.script, amount: BigInt(u.value) },
      });
      totalIn += BigInt(u.value);
      inputsCount++;
      const estVbytes = BigInt(11 + inputsCount * 68 + 2 * 31);
      if (totalIn >= sendSats + estVbytes * BigInt(satPerVb)) break;
    }

    const finalFee = BigInt(11 + inputsCount * 68 + 2 * 31) * BigInt(satPerVb);
    if (totalIn < sendSats + finalFee) {
      throw new Error(`Недостаточно BTC с учётом комиссии сети (${Number(finalFee) / 1e8} BTC)`);
    }

    tx.addOutputAddress(to, sendSats);
    const change = totalIn - sendSats - finalFee;
    if (change > 546n) {
      tx.addOutputAddress(fromAddr, change);
    }

    tx.sign(keys.btcPriv);
    tx.finalize();

    const broadcastRes = await fetch('https://mempool.space', {
      method: 'POST',
      body: tx.hex,
    });
    const resText = await broadcastRes.text();
    if (!broadcastRes.ok) throw new Error(`Ошибка сети BTC: ${resText}`);
    return resText.trim();
  }

  // ================= 3. TRON (TRX) & USDT TRC-20 =================
  if (asset === 'TRX' || asset === 'USDT_TRC20') {
    const fromHex = bytesToHex(bs58.decode(account.addresses.TRX).slice(0, 21));
    const toHex = bytesToHex(bs58.decode(to).slice(0, 21));

    let rawTx: any;
    if (asset === 'TRX') {
      rawTx = await fetch('https://trongrid.io', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          owner_address: fromHex,
          to_address: toHex,
          amount: Math.round(amount * 1e6),
        }),
      }).then((r) => r.json());
    } else {
      // Вызов transfer(address,uint256) контракта USDT TRC-20 (TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t)
      const usdtContractHex = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c';
      const cleanTo20 = toHex.slice(2).padStart(64, '0');
      const amtHex = BigInt(Math.round(amount * 1e6)).toString(16).padStart(64, '0');
      const trigger = await fetch('https://trongrid.io', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          owner_address: fromHex,
          contract_address: usdtContractHex,
          function_selector: 'transfer(address,uint256)',
          parameter: cleanTo20 + amtHex,
          fee_limit: 30_000_000,
        }),
      }).then((r) => r.json());
      if (!trigger.result?.result) throw new Error('Ошибка сборки контракта USDT TRC-20');
      rawTx = trigger.transaction;
    }

    if (!rawTx?.txID) throw new Error(rawTx?.Error || 'Ошибка создания транзакции TRON');

    const sig = secp256k1.sign(hexToBytes(rawTx.txID), keys.trxPriv);
    const sigHex = sig.toCompactHex() + (sig.recovery === 0 ? '00' : '01');
    rawTx.signature = [sigHex];

    const broad = await fetch('https://trongrid.io', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rawTx),
    }).then((r) => r.json());

    if (!broad.result) throw new Error(broad.message || 'Сеть TRON отклонила транзакцию');
    return rawTx.txID;
  }

  // ================= 4. SOLANA (SOL) =================
  if (asset === 'SOL') {
    const pubKey = ed25519.getPublicKey(keys.solSeed);
    const toPub = bs58.decode(to);
    const bhRes = await fetch('https://solana.com', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestBlockhash', params: [] }),
    }).then((r) => r.json());
    const blockhashBytes = bs58.decode(bhRes.result.value.blockhash);

    // Сборка нативной инструкции SystemProgram.Transfer (Legacy Message)
    const lamports = BigInt(Math.round(amount * 1e9));
    const ixData = new Uint8Array(12);
    new DataView(ixData.buffer).setUint32(0, 2, true); // Transfer instruction index = 2
    new DataView(ixData.buffer).setBigUint64(4, lamports, true);

    const sysProg = new Uint8Array(32); // 11111111111111111111111111111111
    const msg = new Uint8Array([
      1, 0, 1, // Header: 1 signer, 0 readonly signed, 1 readonly unsigned
      3, ...pubKey, ...toPub, ...sysProg, // 3 accounts
      ...blockhashBytes,
      1, // 1 instruction
      2, // program id index (sysProg)
      2, 0, 1, // 2 account indices: from(0), to(1)
      12, ...ixData,
    ]);

    const signature = ed25519.sign(msg, keys.solSeed);
    const wireTx = new Uint8Array([1, ...signature, ...msg]);
    const b64Tx = btoa(String.fromCharCode(...wireTx));

    const sendRes = await fetch('https://solana.com', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'sendTransaction',
        params: [b64Tx, { encoding: 'base64' }],
      }),
    }).then((r) => r.json());

    if (sendRes.error) throw new Error(sendRes.error.message || 'Ошибка сети Solana');
    return sendRes.result;
  }

  // ================= 5. TON & NOTCOIN =================
  if (asset === 'TON' || asset === 'NOT') {
    const info = await fetch(`https://toncenter.com{account.addresses.TON}`).then((r) => r.json());
    if (info.result?.state !== 'active') {
      throw new Error('Кошелёк TON ещё не активирован в сети (пополните его минимум на 0.05 TON для первой транзакции)');
    }
    throw new Error('Для отправки TON/NOT подключите API-ключ Toncenter v3 в настройках узла');
  }

  throw new Error(`Неизвестный актив: ${asset}`);
}

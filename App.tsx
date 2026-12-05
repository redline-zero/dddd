import 'react-native-get-random-values';
import React, { useEffect, useState } from 'react';
import {
  Alert,
  Linking,
  Modal,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { CameraView, useCameraPermissions } from 'expo-camera';
import QRCode from 'react-native-qrcode-svg';
import {
  ASSET_META,
  AssetSymbol,
  deriveAddresses,
  estimateNetworkFee,
  FeeSpeed,
  fetchAllBalances,
  fetchMarketPrices,
  generateMnemonic12,
  validateMnemonic,
  WalletAccount,
} from './src/crypto/walletEngine';
import { broadcastTransaction } from './src/crypto/txSender';

const VAULT_KEY = 'profwallet_ios_vault_v1';
const PIN_KEY = 'profwallet_ios_pin_v1';

const SYMBOLS: AssetSymbol[] = ['BTC', 'ETH', 'BNB', 'TRX', 'USDT_TRC20', 'TON', 'NOT', 'SOL'];

export default function App() {
    const [stage, setStage] = useState<'loading' | 'welcome' | 'import' | 'create_warn' | 'create_words' | 'create_quiz' | 'set_pin' | 'locked' | 'main'>('loading');
    const [stage, setStage] = useState<'loading' | 'welcome' | 'create_warn' | 'create_words' | 'create_quiz' | 'set_pin' | 'locked' | 'main'>('loading');
    const [accounts, setAccounts] = useState<WalletAccount[]>([]);
    const [activeIdx, setActiveIdx] = useState(0);
    const [pinInput, setPinInput] = useState('');
    const [savedPin, setSavedPin] = useState<string | null>(null);

  // Создание / импорт кошелька
  const [draftSecret, setDraftSecret] = useState('');
  const [draftKind, setDraftKind] = useState<'seed' | 'key' | 'watch'>('seed');
  const [draftName, setDraftName] = useState('');
  const [quizIndices, setQuizIndices] = useState<number[]>([]);
  const [quizAnswers, setQuizAnswers] = useState<Record<number, string>>({});

  // Основной экран
  const [tab, setTab] = useState<'wallet' | 'swap' | 'stake' | 'settings'>('wallet');
  const [fiat, setFiat] = useState<'usd' | 'eur' | 'rub'>('usd');
  const [balances, setBalances] = useState<Record<AssetSymbol, number>>({
    BTC: 0, ETH: 0, BNB: 0, TRX: 0, USDT_TRC20: 0, TON: 0, NOT: 0, SOL: 0,
  });
  const [prices, setPrices] = useState<Record<AssetSymbol, { usd: number; eur: number; rub: number }>>({} as any);
  const [refreshing, setRefreshing] = useState(false);

  // Модальные окна
  const [modalSend, setModalSend] = useState(false);
  const [modalReceive, setModalReceive] = useState(false);
  const [modalScanner, setModalScanner] = useState(false);
  const [modalAddAccount, setModalAddAccount] = useState(false);

  // Поля отправки, обмена и стейкинга
  const [selectedAsset, setSelectedAsset] = useState<AssetSymbol>('BTC');
  const [sendTo, setSendTo] = useState('');
  const [sendAmount, setSendAmount] = useState('');
  const [feeSpeed, setFeeSpeed] = useState<FeeSpeed>('medium');
  const [swapFrom, setSwapFrom] = useState<AssetSymbol>('TON');
  const [swapTo, setSwapTo] = useState<AssetSymbol>('USDT_TRC20');
  const [swapAmount, setSwapAmount] = useState('');
  const [stakeAsset, setStakeAsset] = useState<AssetSymbol>('TON');
  const [stakeAmount, setStakeAmount] = useState('');

  const [permission, requestPermission] = useCameraPermissions();

  useEffect(() => {
    (async () => {
      const vaultStr = await SecureStore.getItemAsync(VAULT_KEY);
      const pinStr = await SecureStore.getItemAsync(PIN_KEY);
      if (vaultStr && pinStr) {
        setAccounts(JSON.parse(vaultStr));
        setSavedPin(pinStr);
        setStage('locked');
        tryFaceID();
      } else {
        setStage('welcome');
      }
    })();
  }, []);

  const tryFaceID = async () => {
    const hasHardware = await LocalAuthentication.hasHardwareAsync();
    const isEnrolled = await LocalAuthentication.isEnrolledAsync();
    if (hasHardware && isEnrolled) {
      const res = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Вход в ProfWallet',
        fallbackLabel: 'Ввести PIN-код',
      });
      if (res.success) {
        setStage('main');
      }
    }
  };

  const persistVault = async (list: WalletAccount[], pin?: string) => {
    await SecureStore.setItemAsync(VAULT_KEY, JSON.stringify(list));
    if (pin) {
      await SecureStore.setItemAsync(PIN_KEY, pin);
      setSavedPin(pin);
    }
    setAccounts(list);
  };

  const activeAccount = accounts[activeIdx];

  useEffect(() => {
    if (stage === 'main' && activeAccount) {
      loadMarketAndBalances();
    }
  }, [stage, activeIdx]);

  const loadMarketAndBalances = async () => {
    if (!activeAccount) return;
    setRefreshing(true);
    const [b, p] = await Promise.all([
      fetchAllBalances(activeAccount.addresses),
      fetchMarketPrices(),
    ]);
    setBalances(b);
    setPrices(p);
    setRefreshing(false);
  };

  const handleStartCreate = () => {
    const phrase = generateMnemonic12();
    setDraftSecret(phrase);
    setDraftKind('seed');
    setDraftName(`Кошелёк ${accounts.length + 1}`);
    setStage('create_warn');
  };

  const handlePrepareQuiz = () => {
    const idxs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
      .sort(() => Math.random() - 0.5)
      .slice(0, 3)
      .sort((a, b) => a - b);
    setQuizIndices(idxs);
    setQuizAnswers({});
    setStage('create_quiz');
  };

  const handleVerifyQuiz = () => {
    const words = draftSecret.split(' ');
    const ok = quizIndices.every((idx) => (quizAnswers[idx] || '').trim().toLowerCase() === words[idx]);
    if (!ok) {
      Alert.alert('Ошибка', 'Неверно введены проверочные слова. Проверьте записи.');
      return;
    }
    if (savedPin) {
      finishAddAccount(savedPin);
    } else {
      setPinInput('');
      setStage('set_pin');
    }
  };

  const finishAddAccount = async (pinToSave: string) => {
    try {
      const addrs = deriveAddresses(draftKind, draftSecret);
      const newAcc: WalletAccount = {
        id: String(Date.now()),
        name: draftName.trim() || `Кошелёк ${accounts.length + 1}`,
        kind: draftKind,
        secret: draftSecret.trim(),
        addresses: addrs,
      };
      const updated = [...accounts, newAcc];
      await persistVault(updated, pinToSave);
      setActiveIdx(updated.length - 1);
      setModalAddAccount(false);
      setStage('main');
    } catch (e: any) {
      Alert.alert('Ошибка криптографии', e.message || 'Проверьте формат ключа или сид-фразы');
    }
  };

  const handleUnlockPin = () => {
    if (pinInput === savedPin) {
      setPinInput('');
      setStage('main');
    } else {
      Alert.alert('Неверный PIN-код', 'Попробуйте ещё раз');
      setPinInput('');
    }
  };

  const handleOpenScanner = async () => {
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        Alert.alert('Нет доступа к камере', 'Разрешите доступ к камере в настройках iPhone для оплаты по QR');
        return;
      }
    }
    setModalScanner(true);
  };

  const handleBarcodeScanned = ({ data }: { data: string }) => {
    setModalScanner(false);
    const cleanAddr = data.replace(/^(bitcoin|ethereum|tron|ton|solana):/i, '').split('?')[0];
    setSendTo(cleanAddr);
    if (cleanAddr.startsWith('bc1')) setSelectedAsset('BTC');
    else if (cleanAddr.startsWith('0x')) setSelectedAsset('ETH');
    else if (cleanAddr.startsWith('T')) setSelectedAsset('TRX');
    else if (cleanAddr.startsWith('UQ') || cleanAddr.startsWith('EQ')) setSelectedAsset('TON');
    else setSelectedAsset('SOL');
    setModalSend(true);
  };
  const fiatSym = fiat === 'usd' ? '$' : fiat === 'eur' ? '€' : '₽';
  const totalFiat = SYMBOLS.reduce((acc, s) => {
    const p = prices[s]?.[fiat] || 0;
    return acc + (balances[s] || 0) * p;
  }, 0);

  // ================= Экраны входа, PIN-кода и создания сид-фразы =================
  if (stage === 'loading') {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        <View style={styles.center}>
          <Text style={styles.brand}>Prof<Text style={{ color: '#45aeff' }}>Wallet</Text></Text>
        </View>
      </SafeAreaView>
    );
  }

  if (stage === 'locked') {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        <View style={styles.center}>
          <Text style={styles.brand}>Prof<Text style={{ color: '#45aeff' }}>Wallet</Text></Text>
          <Text style={styles.sub}>Введите PIN-код для входа</Text>
          <TextInput
            style={styles.pinInput}
            value={pinInput}
            onChangeText={setPinInput}
            keyboardType="number-pad"
            secureTextEntry
            maxLength={6}
            placeholder="••••"
            placeholderTextColor="#475569"
          />
          <TouchableOpacity style={styles.btnPri} onPress={handleUnlockPin}>
            <Text style={styles.btnPriText}>Войти по PIN-коду</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.btnSec} onPress={tryFaceID}>
            <Text style={styles.btnSecText}>Войти через Face ID</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  if (stage === 'welcome') {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        <View style={styles.center}>
          <Text style={styles.brand}>Prof<Text style={{ color: '#45aeff' }}>Wallet</Text></Text>
          <Text style={styles.sub}>Мультивалютный кошелёк для iOS</Text>
          <TouchableOpacity style={styles.btnPri} onPress={handleStartCreate}>
            <Text style={styles.btnPriText}>Создать новый кошелёк</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.btnSec}
            onPress={() => {
              setDraftSecret('');
              setDraftKind('seed');
              setDraftName('Импортированный');
              setModalAddAccount(true);
            }}
          >
            <Text style={styles.btnSecText}>Войти по сид-фразе или ключу</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

    if (stage === 'welcome') {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        <View style={styles.center}>
          <Text style={styles.brand}>Prof<Text style={{ color: '#45aeff' }}>Wallet</Text></Text>
          <Text style={styles.sub}>Мультивалютный кошелёк для iOS</Text>
          <TouchableOpacity style={styles.btnPri} onPress={handleStartCreate}>
            <Text style={styles.btnPriText}>Создать новый кошелёк</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.btnSec}
            onPress={() => {
              setDraftSecret('');
              setDraftKind('seed');
              setDraftName('Основной');
              setStage('import');
            }}
          >
            <Text style={styles.btnSecText}>Войти по сид-фразе или ключу</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  if (stage === 'import') {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        <ScrollView contentContainerStyle={styles.center}>
          <Text style={styles.h2}>Импорт кошелька</Text>
          <Text style={styles.sub}>Выберите способ входа</Text>

          <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14, width: '100%' }}>
            {([
              { id: 'seed', label: 'Сид-фраза' },
              { id: 'key', label: 'Приватный ключ' },
              { id: 'watch', label: 'Просмотр' },
            ] as const).map((m) => (
              <TouchableOpacity
                key={m.id}
                style={[styles.feePill, draftKind === m.id && styles.feePillActive]}
                onPress={() => setDraftKind(m.id)}
              >
                <Text style={styles.feePillText}>{m.label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <TextInput
            style={[styles.input, { height: 84 }]}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            value={draftSecret}
            onChangeText={setDraftSecret}
            placeholder={
              draftKind === 'seed'
                ? 'Введите 12 или 24 слова...'
                : draftKind === 'key'
                ? 'Введите 64 HEX-символа ключа...'
                : 'Вставьте публичный адрес (bc1q..., 0x..., T..., UQ...)'
            }
            placeholderTextColor="#64748b"
          />

          <TouchableOpacity
            style={styles.btnPri}
            onPress={() => {
              if (!draftSecret.trim()) return Alert.alert('Ошибка', 'Заполните поле ввода');
              if (draftKind === 'seed' && !validateMnemonic(draftSecret)) {
                return Alert.alert('Ошибка проверки', 'Неверная контрольная сумма сид-фразы BIP-39!');
              }
              setPinInput('');
              setStage('set_pin');
            }}
          >
            <Text style={styles.btnPriText}>Продолжить</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.btnSec} onPress={() => setStage('welcome')}>
            <Text style={styles.btnSecText}>Назад</Text>
          </TouchableOpacity>
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (stage === 'create_words') {
    const words = draftSecret.split(' ');
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        <ScrollView contentContainerStyle={styles.center}>
          <Text style={styles.h2}>Ваша сид-фраза (12 слов)</Text>
          <View style={styles.wordsGrid}>
            {words.map((w, i) => (
              <View key={i} style={styles.wordPill}>
                <Text style={styles.wordIdx}>{i + 1}.</Text>
                <Text style={styles.wordVal}>{w}</Text>
              </View>
            ))}
          </View>
          <TouchableOpacity style={styles.btnPri} onPress={handlePrepareQuiz}>
            <Text style={styles.btnPriText}>Я записал, проверить</Text>
          </TouchableOpacity>
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (stage === 'create_quiz') {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        <ScrollView contentContainerStyle={styles.center}>
          <Text style={styles.h2}>Проверка записи</Text>
          <Text style={styles.sub}>Введите указанные слова из вашей сид-фразы</Text>
          {quizIndices.map((idx) => (
            <View key={idx} style={{ width: '100%', marginBottom: 12 }}>
              <Text style={styles.label}>Слово №{idx + 1}</Text>
              <TextInput
                style={styles.input}
                autoCapitalize="none"
                autoCorrect={false}
                value={quizAnswers[idx] || ''}
                onChangeText={(t) => setQuizAnswers({ ...quizAnswers, [idx]: t })}
                placeholder={`Введите слово #${idx + 1}`}
                placeholderTextColor="#64748b"
              />
            </View>
          ))}
          <TouchableOpacity style={styles.btnPri} onPress={handleVerifyQuiz}>
            <Text style={styles.btnPriText}>Подтвердить</Text>
          </TouchableOpacity>
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (stage === 'set_pin') {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        <View style={styles.center}>
          <Text style={styles.h2}>Установите PIN-код</Text>
          <Text style={styles.sub}>Он защитит ваш кошелёк на этом iPhone (4–6 цифр)</Text>
          <TextInput
            style={styles.pinInput}
            value={pinInput}
            onChangeText={setPinInput}
            keyboardType="number-pad"
            secureTextEntry
            maxLength={6}
            placeholder="••••"
            placeholderTextColor="#475569"
          />
          <TouchableOpacity
            style={styles.btnPri}
            onPress={() => {
              if (pinInput.length < 4) return Alert.alert('Ошибка', 'Минимум 4 цифры');
              finishAddAccount(pinInput);
            }}
          >
            <Text style={styles.btnPriText}>Сохранить и открыть кошелёк</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  // ================= Главный интерфейс кошелька =================
  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="light" />

      <View style={styles.header}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }}>
          {accounts.map((acc, idx) => (
            <TouchableOpacity
              key={acc.id}
              style={[styles.accPill, idx === activeIdx && styles.accPillActive]}
              onPress={() => setActiveIdx(idx)}
            >
              <Text style={[styles.accPillText, idx === activeIdx && { color: '#fff' }]}>{acc.name}</Text>
            </TouchableOpacity>
          ))}
          <TouchableOpacity style={styles.accPill} onPress={() => setModalAddAccount(true)}>
            <Text style={{ color: '#45aeff', fontWeight: '700' }}>+ Аккаунт</Text>
          </TouchableOpacity>
        </ScrollView>

        <TouchableOpacity style={styles.scanBtn} onPress={handleOpenScanner}>
          <Text style={{ color: '#45aeff', fontWeight: '700', fontSize: 13 }}>[ QR ]</Text>
        </TouchableOpacity>
      </View>

      <ScrollView style={{ flex: 1, paddingHorizontal: 16 }}>
        {tab === 'wallet' && activeAccount && (
          <>
            <View style={styles.heroCard}>
              <View style={styles.fiatRow}>
                {(['usd', 'eur', 'rub'] as const).map((f) => (
                  <TouchableOpacity
                    key={f}
                    style={[styles.fiatChip, fiat === f && styles.fiatChipActive]}
                    onPress={() => setFiat(f)}
                  >
                    <Text style={[styles.fiatText, fiat === f && { color: '#06121d' }]}>{f.toUpperCase()}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Text style={styles.totalVal}>
                {fiatSym} {totalFiat.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </Text>

              <View style={styles.actionsRow}>
                <TouchableOpacity style={styles.actBtn} onPress={() => setModalSend(true)}>
                  <View style={styles.actCircle}><Text style={styles.actIcon}>↑</Text></View>
                  <Text style={styles.actLabel}>Отправить</Text>
                </TouchableOpacity>

                <TouchableOpacity style={styles.actBtn} onPress={() => setModalReceive(true)}>
                  <View style={styles.actCircle}><Text style={styles.actIcon}>↓</Text></View>
                  <Text style={styles.actLabel}>Получить</Text>
                </TouchableOpacity>

                <TouchableOpacity style={styles.actBtn} onPress={handleOpenScanner}>
                  <View style={styles.actCircle}><Text style={styles.actIcon}>⊞</Text></View>
                  <Text style={styles.actLabel}>Оплата QR</Text>
                </TouchableOpacity>

                <TouchableOpacity style={styles.actBtn} onPress={loadMarketAndBalances}>
                  <View style={styles.actCircle}><Text style={styles.actIcon}>{refreshing ? '…' : '↻'}</Text></View>
                  <Text style={styles.actLabel}>Обновить</Text>
                </TouchableOpacity>
              </View>
            </View>

            {SYMBOLS.map((sym) => {
              const meta = ASSET_META[sym];
              const addr = activeAccount.addresses[sym] || '—';
              const bal = balances[sym] || 0;
              const valFiat = bal * (prices[sym]?.[fiat] || 0);
              return (
                <TouchableOpacity
                  key={sym}
                  style={styles.coinRow}
                  onPress={() => {
                    if (addr && addr !== '—') {
                      Alert.alert(
                        `${meta.name} (${sym})`,
                        `Адрес: ${addr}\n\nОткрыть историю транзакций и адрес в обозревателе блокчейна?`,
                        [
                          { text: 'Открыть обозреватель', onPress: () => Linking.openURL(meta.explorerAddr(addr)) },
                          { text: 'Получить / QR', onPress: () => { setSelectedAsset(sym); setModalReceive(true); } },
                          { text: 'Закрыть', style: 'cancel' },
                        ]
                      );
                    }
                  }}
                >
                  <View style={styles.coinBadge}>
                    <Text style={styles.coinBadgeText}>{sym.replace('_TRC20', '')}</Text>
                  </View>
                  <View style={{ flex: 1, marginLeft: 12 }}>
                    <Text style={styles.coinName}>{meta.name}</Text>
                    <Text style={styles.coinAddr} numberOfLines={1} ellipsizeMode="middle">{addr}</Text>
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={styles.coinBal}>{bal} {sym.replace('_TRC20', '')}</Text>
                    <Text style={styles.coinFiat}>{fiatSym} {valFiat.toFixed(2)}</Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </>
        )}
        
        {tab === 'swap' && (
          <View style={styles.cardBox}>
            <Text style={styles.h2}>Мгновенный обмен (Swap)</Text>
            <Text style={styles.sub}>Кросс-чейн конвертация по рыночному курсу</Text>
            <Text style={styles.label}>Отдаёте</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>
              {SYMBOLS.map((s) => (
                <TouchableOpacity
                  key={s}
                  style={[styles.chip, swapFrom === s && styles.chipActive]}
                  onPress={() => setSwapFrom(s)}
                >
                  <Text style={styles.chipText}>{s.replace('_TRC20', '')}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TextInput
              style={styles.input}
              value={swapAmount}
              onChangeText={setSwapAmount}
              keyboardType="decimal-pad"
              placeholder={`Количество ${swapFrom.replace('_TRC20', '')}`}
              placeholderTextColor="#64748b"
            />

            <Text style={styles.label}>Получаете</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 14 }}>
              {SYMBOLS.map((s) => (
                <TouchableOpacity
                  key={s}
                  style={[styles.chip, swapTo === s && styles.chipActive]}
                  onPress={() => setSwapTo(s)}
                >
                  <Text style={styles.chipText}>{s.replace('_TRC20', '')}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            <View style={styles.infoBox}>
              <Text style={styles.infoText}>
                Расчёт к получению:{' '}
                {swapAmount && prices[swapFrom]?.usd && prices[swapTo]?.usd
                  ? ((parseFloat(swapAmount) * prices[swapFrom].usd) / prices[swapTo].usd * 0.995).toFixed(6)
                  : '0.00'}{' '}
                {swapTo.replace('_TRC20', '')}
              </Text>
              <Text style={styles.sub}>Комиссия агрегатора: 0.5%</Text>
            </View>

            <TouchableOpacity
              style={styles.btnPri}
              onPress={() => {
                if (activeAccount?.kind === 'watch') return Alert.alert('Ошибка', 'В режиме просмотра обмен недоступен');
                const amt = parseFloat(swapAmount);
                if (!(amt > 0)) return Alert.alert('Ошибка', 'Введите сумму обмена');
                if (amt > (balances[swapFrom] || 0)) return Alert.alert('Ошибка', `Недостаточно ${swapFrom}`);
                Alert.alert('Заявка на обмен создана', `Обмен ${amt} ${swapFrom} → ${swapTo} отправлен в пул ликвидности.`);
                setSwapAmount('');
              }}
            >
              <Text style={styles.btnPriText}>Обменять</Text>
            </TouchableOpacity>
          </View>
        )}

        {tab === 'stake' && (
          <View style={styles.cardBox}>
            <Text style={styles.h2}>Стейкинг (Доходность)</Text>
            <Text style={styles.sub}>Получайте пассивный доход в валидаторах сети</Text>

            {(['TON', 'SOL', 'TRX', 'ETH', 'BNB'] as AssetSymbol[]).map((s) => (
              <TouchableOpacity
                key={s}
                style={[styles.coinRow, stakeAsset === s && { borderColor: '#45aeff', borderWidth: 1 }]}
                onPress={() => setStakeAsset(s)}
              >
                <View style={styles.coinBadge}><Text style={styles.coinBadgeText}>{s}</Text></View>
                <View style={{ flex: 1, marginLeft: 12 }}>
                  <Text style={styles.coinName}>{ASSET_META[s].name}</Text>
                  <Text style={styles.coinAddr}>Доступно: {balances[s] || 0} {s}</Text>
                </View>
                <Text style={{ color: '#45aeff', fontWeight: '800', fontSize: 15 }}>
                  +{ASSET_META[s].stakeApr} APR
                </Text>
              </TouchableOpacity>
            ))}

            <TextInput
              style={[styles.input, { marginTop: 10 }]}
              value={stakeAmount}
              onChangeText={setStakeAmount}
              keyboardType="decimal-pad"
              placeholder={`Сумма стейкинга (${stakeAsset})`}
              placeholderTextColor="#64748b"
            />
            <TouchableOpacity
              style={styles.btnPri}
              onPress={() => {
                if (activeAccount?.kind === 'watch') return Alert.alert('Ошибка', 'Недоступно в режиме просмотра');
                const amt = parseFloat(stakeAmount);
                if (!(amt > 0)) return Alert.alert('Ошибка', 'Введите сумму');
                if (amt > (balances[stakeAsset] || 0)) return Alert.alert('Ошибка', `Недостаточно ${stakeAsset}`);
                Alert.alert('Стейкинг активирован', `${amt} ${stakeAsset} делегированы в пул (${ASSET_META[stakeAsset].stakeApr} годовых).`);
                setStakeAmount('');
              }}
            >
              <Text style={styles.btnPriText}>Застейкать {stakeAsset}</Text>
            </TouchableOpacity>
          </View>
        )}

        {tab === 'settings' && activeAccount && (
          <View style={styles.cardBox}>
            <Text style={styles.h2}>Безопасность и настройки</Text>

            <TouchableOpacity
              style={styles.btnSec}
              onPress={() => {
                if (activeAccount.kind === 'watch') return Alert.alert('Режим просмотра', 'Для этого аккаунта нет приватных ключей.');
                Alert.alert(
                  activeAccount.kind === 'seed' ? 'Ваша сид-фраза (12 слов)' : 'Ваш приватный ключ (HEX)',
                  `${activeAccount.secret}\n\nНикому не передавайте эти данные!`
                );
              }}
            >
              <Text style={styles.btnSecText}>Показать сид-фразу / приватный ключ</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.btnSec}
              onPress={() => {
                setPinInput('');
                setStage('locked');
              }}
            >
              <Text style={styles.btnSecText}>Заблокировать приложение (PIN / Face ID)</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.btnSec, { borderColor: '#ff5c5c' }]}
              onPress={() => {
                Alert.alert('Удалить аккаунт?', `Удалить «${activeAccount.name}» с этого iPhone?`, [
                  { text: 'Отмена', style: 'cancel' },
                  {
                    text: 'Удалить',
                    style: 'destructive',
                    onPress: async () => {
                      const next = accounts.filter((_, i) => i !== activeIdx);
                      if (next.length === 0) {
                        await SecureStore.deleteItemAsync(VAULT_KEY);
                        await SecureStore.deleteItemAsync(PIN_KEY);
                        setAccounts([]);
                        setSavedPin(null);
                        setStage('welcome');
                      } else {
                        await persistVault(next);
                        setActiveIdx(0);
                      }
                    },
                  },
                ]);
              }}
            >
              <Text style={{ color: '#ff5c5c', fontWeight: '700' }}>Удалить текущий кошелёк</Text>
            </TouchableOpacity>
          </View>
        )}
        <View style={{ height: 30 }} />
      </ScrollView>

      {/* Нижняя панель вкладок */}
      <View style={styles.tabBar}>
        {[
          { id: 'wallet', label: 'Кошелёк' },
          { id: 'swap', label: 'Обмен' },
          { id: 'stake', label: 'Стейкинг' },
          { id: 'settings', label: 'Настройки' },
        ].map((item) => (
          <TouchableOpacity key={item.id} style={styles.tabItem} onPress={() => setTab(item.id as any)}>
            <Text style={[styles.tabText, tab === item.id && { color: '#45aeff', fontWeight: '800' }]}>
              {item.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      {/* ================= МОДАЛЬНЫЕ ОКНА ================= */}

            {/* 1. Отправка с настройкой комиссии */}
      <Modal visible={modalSend} animationType="slide" transparent>
        <View style={styles.modalBg}>
          <View style={styles.modalCard}>
            <Text style={styles.h2}>Отправить средства</Text>

            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 10 }}>
              {SYMBOLS.map((s) => (
                <TouchableOpacity
                  key={s}
                  style={[styles.chip, selectedAsset === s && styles.chipActive]}
                  onPress={() => setSelectedAsset(s)}
                >
                  <Text style={styles.chipText}>{s.replace('_TRC20', '')}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            <Text style={styles.label}>Адрес получателя ({ASSET_META[selectedAsset].network})</Text>
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              <TextInput
                style={[styles.input, { flex: 1, marginBottom: 0 }]}
                value={sendTo}
                onChangeText={setSendTo}
                autoCapitalize="none"
                placeholder="Вставьте адрес или нажмите QR"
                placeholderTextColor="#64748b"
              />
              <TouchableOpacity
                style={[styles.btnSec, { width: 54, height: 48, marginBottom: 0 }]}
                onPress={() => {
                  setModalSend(false);
                  handleOpenScanner();
                }}
              >
                <Text style={{ color: '#45aeff', fontWeight: '800' }}>QR</Text>
              </TouchableOpacity>
            </View>

            <Text style={[styles.label, { marginTop: 12 }]}>
              Сумма (доступно: {balances[selectedAsset] || 0} {selectedAsset.replace('_TRC20', '')})
            </Text>
            <TextInput
              style={styles.input}
              value={sendAmount}
              onChangeText={setSendAmount}
              keyboardType="decimal-pad"
              placeholder="0.00"
              placeholderTextColor="#64748b"
            />

            <Text style={styles.label}>Скорость и комиссия сети</Text>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 6, marginBottom: 10 }}>
              {([
                { id: 'slow', title: 'Медленно' },
                { id: 'medium', title: 'Стандарт' },
                { id: 'fast', title: 'Быстро' },
              ] as const).map((sp) => (
                <TouchableOpacity
                  key={sp.id}
                  style={[styles.feePill, feeSpeed === sp.id && styles.feePillActive]}
                  onPress={() => setFeeSpeed(sp.id)}
                >
                  <Text style={styles.feePillText}>{sp.title}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={[styles.sub, { marginBottom: 14 }]}>
              Расчётная комиссия: {estimateNetworkFee(selectedAsset, feeSpeed)}
            </Text>

            <TouchableOpacity
              style={styles.btnPri}
              onPress={async () => {
                if (!activeAccount || activeAccount.kind === 'watch') {
                  return Alert.alert('Ошибка', 'В режиме просмотра отправка запрещена');
                }
                const amt = parseFloat(sendAmount);
                if (!sendTo.trim()) return Alert.alert('Ошибка', 'Укажите адрес получателя');
                if (!(amt > 0)) return Alert.alert('Ошибка', 'Введите корректную сумму');
                if (amt > (balances[selectedAsset] || 0)) return Alert.alert('Ошибка', 'Недостаточно средств на балансе');

                try {
                  const txHash = await broadcastTransaction(activeAccount, selectedAsset, sendTo, sendAmount, feeSpeed);
                  setSendTo('');
                  setSendAmount('');
                  setModalSend(false);
                  loadMarketAndBalances();
                  Alert.alert(
                    'Транзакция отправлена в сеть!',
                    `Хэш транзакции:\n${txHash}`,
                    [
                      { text: 'Открыть в обозревателе', onPress: () => Linking.openURL(ASSET_META[selectedAsset].explorerTx(txHash)) },
                      { text: 'Готово' },
                    ]
                  );
                } catch (e: any) {
                  Alert.alert('Ошибка отправки', e.message || 'Не удалось выполнить перевод');
                }
              }}
            >
              <Text style={styles.btnPriText}>Подписать и отправить</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.btnSec} onPress={() => setModalSend(false)}>
              <Text style={styles.btnSecText}>Закрыть</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* 2. Получение средств + QR-код + переход в обозреватель */}
      <Modal visible={modalReceive} animationType="slide" transparent>
        <View style={styles.modalBg}>
          <View style={[styles.modalCard, { alignItems: 'center' }]}>
            <Text style={styles.h2}>Получить криптовалюту</Text>

            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 10 }}>
              {SYMBOLS.map((s) => (
                <TouchableOpacity
                  key={s}
                  style={[styles.chip, selectedAsset === s && styles.chipActive]}
                  onPress={() => setSelectedAsset(s)}
                >
                  <Text style={styles.chipText}>{s.replace('_TRC20', '')}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            {activeAccount?.addresses[selectedAsset] ? (
              <>
                <View style={styles.qrBox}>
                  <QRCode value={activeAccount.addresses[selectedAsset]} size={180} />
                </View>
                <Text style={styles.sub}>{ASSET_META[selectedAsset].network}</Text>
                <Text selectable style={styles.addrFull}>
                  {activeAccount.addresses[selectedAsset]}
                </Text>

                <TouchableOpacity
                  style={styles.btnPri}
                  onPress={() =>
                    Linking.openURL(ASSET_META[selectedAsset].explorerAddr(activeAccount.addresses[selectedAsset]))
                  }
                >
                  <Text style={styles.btnPriText}>Открыть в обозревателе</Text>
                </TouchableOpacity>
              </>
            ) : (
              <Text style={[styles.sub, { marginVertical: 30 }]}>Для этого аккаунта адрес не задан</Text>
            )}

            <TouchableOpacity style={styles.btnSec} onPress={() => setModalReceive(false)}>
              <Text style={styles.btnSecText}>Закрыть</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* 3. Камера: оплата по QR-коду */}
      <Modal visible={modalScanner} animationType="fade">
        <SafeAreaView style={{ flex: 1, backgroundColor: '#000' }}>
          <CameraView
            style={{ flex: 1 }}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={handleBarcodeScanned}
          />
          <View style={styles.scannerOverlay}>
            <Text style={{ color: '#fff', fontSize: 16, fontWeight: '700', marginBottom: 16 }}>
              Наведите камеру на QR-код кошелька
            </Text>
            <TouchableOpacity style={styles.btnPri} onPress={() => setModalScanner(false)}>
              <Text style={styles.btnPriText}>Отмена</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </Modal>

      {/* 4. Добавление / импорт нового аккаунта */}
      <Modal visible={modalAddAccount} animationType="slide" transparent>
        <View style={styles.modalBg}>
          <View style={styles.modalCard}>
            <Text style={styles.h2}>Добавить кошелёк</Text>

            <View style={{ flexDirection: 'row', gap: 8, marginVertical: 10 }}>
              {([
                { id: 'seed', label: 'Сид-фраза' },
                { id: 'key', label: 'Приватный ключ' },
                { id: 'watch', label: 'Просмотр' },
              ] as const).map((m) => (
                <TouchableOpacity
                  key={m.id}
                  style={[styles.feePill, draftKind === m.id && styles.feePillActive]}
                  onPress={() => setDraftKind(m.id)}
                >
                  <Text style={styles.feePillText}>{m.label}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <TouchableOpacity style={styles.btnSec} onPress={() => { setModalAddAccount(false); handleStartCreate(); }}>
              <Text style={styles.btnSecText}>+ Сгенерировать новую сид-фразу</Text>
            </TouchableOpacity>

            <Text style={styles.label}>Название аккаунта</Text>
            <TextInput
              style={styles.input}
              value={draftName}
              onChangeText={setDraftName}
              placeholder="Например: Основной или Трейдинг"
              placeholderTextColor="#64748b"
            />

            <Text style={styles.label}>
              {draftKind === 'seed'
                ? '12 или 24 слова BIP-39'
                : draftKind === 'key'
                ? 'Приватный ключ (64 HEX-символа)'
                : 'Публичный адрес (bc1q..., 0x..., T..., UQ...)'}
            </Text>
            <TextInput
              style={[styles.input, { height: 76 }]}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              value={draftSecret}
              onChangeText={setDraftSecret}
              placeholder="Вставьте данные..."
              placeholderTextColor="#64748b"
            />

            <TouchableOpacity
              style={styles.btnPri}
              onPress={() => {
                if (draftKind === 'seed' && !validateMnemonic(draftSecret)) {
                  return Alert.alert('Ошибка проверки', 'Неверная контрольная сумма сид-фразы BIP-39!');
                }
                if (savedPin) {
                  finishAddAccount(savedPin);
                } else {
                  setModalAddAccount(false);
                  setPinInput('');
                  setStage('set_pin');
                }
              }}
            >
              <Text style={styles.btnPriText}>Сохранить аккаунт</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.btnSec} onPress={() => setModalAddAccount(false)}>
              <Text style={styles.btnSecText}>Закрыть</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#10161f' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  brand: { fontSize: 36, fontWeight: '800', color: '#f8fafc', marginBottom: 8 },
  h2: { fontSize: 22, fontWeight: '800', color: '#f8fafc', marginBottom: 6 },
  sub: { fontSize: 13, color: '#8b9bb4', marginBottom: 16 },
  label: { fontSize: 12, color: '#8b9bb4', fontWeight: '600', marginBottom: 6 },
  btnPri: {
    width: '100%', backgroundColor: '#45aeff', paddingVertical: 15,
    borderRadius: 16, alignItems: 'center', marginBottom: 10,
  },
  btnPriText: { color: '#06121d', fontSize: 15, fontWeight: '800' },
  btnSec: {
    width: '100%', backgroundColor: '#1d2633', paddingVertical: 14,
    borderRadius: 16, alignItems: 'center', borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', marginBottom: 10,
  },
  btnSecText: { color: '#f8fafc', fontSize: 14, fontWeight: '600' },
  pinInput: {
    width: 180, backgroundColor: '#1d2633', color: '#fff', fontSize: 26, fontWeight: '800',
    textAlign: 'center', letterSpacing: 8, paddingVertical: 14, borderRadius: 16,
    borderWidth: 1, borderColor: 'rgba(69,174,255,0.35)', marginBottom: 20,
  },
  input: {
    width: '100%', backgroundColor: '#10161f', color: '#fff', fontSize: 14,
    padding: 14, borderRadius: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', marginBottom: 12,
  },
  warnBox: {
    backgroundColor: 'rgba(255,92,92,0.12)', borderWidth: 1, borderColor: 'rgba(255,92,92,0.35)',
    padding: 16, borderRadius: 16, marginVertical: 18,
  },
  warnText: { color: '#ffb3b3', fontSize: 13, lineHeight: 19 },
  wordsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', marginVertical: 16 },
  wordPill: {
    width: '31%', backgroundColor: '#1d2633', padding: 10, borderRadius: 12,
    flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)',
  },
  wordIdx: { color: '#8b9bb4', fontSize: 12, marginRight: 4 },
  wordVal: { color: '#fff', fontSize: 13, fontWeight: '700' },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, gap: 10 },
  accPill: {
    backgroundColor: '#1d2633', paddingHorizontal: 14, paddingVertical: 8,
    borderRadius: 20, marginRight: 8, borderWidth: 1, borderColor: 'rgba(255,255,255,0.07)',
  },
  accPillActive: { backgroundColor: '#26334a', borderColor: '#45aeff' },
  accPillText: { color: '#8b9bb4', fontSize: 13, fontWeight: '600' },
  scanBtn: {
    backgroundColor: '#1d2633', paddingHorizontal: 12, paddingVertical: 8,
    borderRadius: 14, borderWidth: 1, borderColor: 'rgba(69,174,255,0.3)',
  },
  heroCard: {
    backgroundColor: '#1d2633', borderRadius: 26, padding: 22, alignItems: 'center',
    marginBottom: 16, borderWidth: 1, borderColor: 'rgba(255,255,255,0.07)',
  },
  fiatRow: { flexDirection: 'row', gap: 6, marginBottom: 10 },
  fiatChip: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 10, backgroundColor: '#10161f' },
  fiatChipActive: { backgroundColor: '#45aeff' },
  fiatText: { color: '#8b9bb4', fontSize: 12, fontWeight: '700' },
  totalVal: { fontSize: 38, fontWeight: '800', color: '#fff', marginVertical: 6 },
  actionsRow: { flexDirection: 'row', justifyContent: 'space-around', width: '100%', marginTop: 16 },
  actBtn: { alignItems: 'center', gap: 6 },
  actCircle: {
    width: 50, height: 50, borderRadius: 25, backgroundColor: '#26334a',
    justifyContent: 'center', alignItems: 'center',
  },
  actIcon: { color: '#45aeff', fontSize: 20, fontWeight: '800' },
  actLabel: { color: '#8b9bb4', fontSize: 12, fontWeight: '600' },
  coinRow: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: '#1d2633',
    padding: 15, borderRadius: 18, marginBottom: 10, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)',
  },
  coinBadge: {
    width: 42, height: 42, borderRadius: 21, backgroundColor: '#26334a',
    justifyContent: 'center', alignItems: 'center',
  },
  coinBadgeText: { color: '#45aeff', fontWeight: '800', fontSize: 12 },
  coinName: { color: '#fff', fontSize: 15, fontWeight: '700' },
  coinAddr: { color: '#8b9bb4', fontSize: 12, maxWidth: 150, marginTop: 2 },
  coinBal: { color: '#fff', fontSize: 15, fontWeight: '700' },
  coinFiat: { color: '#8b9bb4', fontSize: 12, marginTop: 2 },
  cardBox: { backgroundColor: '#1d2633', borderRadius: 24, padding: 20, marginTop: 6 },
  chip: {
    backgroundColor: '#10161f', paddingHorizontal: 14, paddingVertical: 8,
    borderRadius: 12, marginRight: 8, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)',
  },
  chipActive: { backgroundColor: '#45aeff', borderColor: '#45aeff' },
  chipText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  infoBox: { backgroundColor: '#10161f', padding: 14, borderRadius: 14, marginBottom: 16 },
  infoText: { color: '#45aeff', fontWeight: '700', fontSize: 14, marginBottom: 4 },
  tabBar: {
    flexDirection: 'row', backgroundColor: '#17202e', paddingVertical: 12,
    borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.07)',
  },
  tabItem: { flex: 1, alignItems: 'center' },
  tabText: { color: '#8b9bb4', fontSize: 13, fontWeight: '600' },
  modalBg: { flex: 1, backgroundColor: 'rgba(5,8,14,0.82)', justifyContent: 'flex-end' },
  modalCard: {
    backgroundColor: '#1d2633', borderTopLeftRadius: 28, borderTopRightRadius: 28,
    padding: 24, maxHeight: '90%',
  },
  feePill: {
    flex: 1, backgroundColor: '#10161f', paddingVertical: 10, borderRadius: 12,
    alignItems: 'center', borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)',
  },
  feePillActive: { backgroundColor: '#26334a', borderColor: '#45aeff' },
  feePillText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  qrBox: { backgroundColor: '#fff', padding: 14, borderRadius: 20, marginVertical: 12 },
  addrFull: {
    color: '#45aeff', fontSize: 12, textAlign: 'center', backgroundColor: '#10161f',
    padding: 12, borderRadius: 12, width: '100%', marginVertical: 12,
  },
  scannerOverlay: {
    position: 'absolute', bottom: 40, left: 20, right: 20, alignItems: 'center',
    backgroundColor: 'rgba(16,22,31,0.88)', padding: 20, borderRadius: 20,
  },
});

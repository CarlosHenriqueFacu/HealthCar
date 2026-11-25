import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  AppState,
  Dimensions,
  Image,
  Modal,
  NativeModules,
  PermissionsAndroid,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming
} from "react-native-reanimated";

import { MaterialCommunityIcons, MaterialIcons } from "@expo/vector-icons";
import { useKeepAwake } from "expo-keep-awake";
import { router, useFocusEffect } from "expo-router";

import { HealthCarHeader } from "@/components/HealthCarHeader";
import { DtcTestSuiteModal } from "../../components/DtcTestSuiteModal";
import { FuelChart } from "../../components/FuelChart";
import { LatencyReportModal } from "../../components/LatencyReportModal";
import { SecuritySyncTestModal } from "../../components/SecuritySyncTestModal";
import { ScreenContainer } from "../../components/screen-container";

import * as Notifications from 'expo-notifications';
import RNBluetoothClassic from "react-native-bluetooth-classic";
import { useApp } from '../../contexts/AppContext';
import { useAuth } from '../../contexts/AuthContext';
import { DEV_MODE_STORAGE_KEY, parseDtcResponse } from "../../utils/dtcParser";
import { sendObdCommand } from "../../utils/obdTelemetryMetrics";

import {
  atualizarDistanciaSessaoLocal,
  atualizarOdometroVeiculoLocal,
  atualizarQuilometragemVeiculoLocal,
  iniciarSessaoLocal,
  obterResumoSessoes,
  obterVeiculoLocal,
  salvarFalhaDTCLocal,
  salvarLeituraTelemetria
} from '../../database/database';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

const { width: SCREEN_WIDTH } = Dimensions.get("window");
const TELEMETRY_IDLE = { speed: 0, rpm: 0, temp: 0, fuel: 0, kmTotal: 0, kmDay: 0, volt: 0 };

let glob_faultsCount = 0;
let glob_lastDtcAlertTime = 0;
const COOLDOWN_MESMO_ERRO = 86400000;

export default function HomeScreen() {
  const { theme, language, t } = useApp();
  const { user, isAccountLoading } = useAuth();

  const locale = language === 'en' ? 'en-US' : 'pt-BR';
  const isDark = theme === 'dark';
  const bgColor = isDark ? '#0A0A0F' : '#F1F5F9';
  const cardColor = isDark ? '#12141A' : '#FFFFFF';
  const textColor = isDark ? '#F0F2FF' : '#0F172A';
  const subTextColor = isDark ? '#8892A4' : '#64748B';
  const borderColor = isDark ? '#1E2235' : '#E2E8F0';
  const iconBgColor = isDark ? '#1E2235' : '#F8FAFC';

  const [isActive, setIsActive] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [telemetry, setTelemetry] = useState(TELEMETRY_IDLE);
  const [batteryStatus, setBatteryStatus] = useState("batDesconhecido");

  const [devMode, setDevMode] = useState(false);
  const [showDtcSuite, setShowDtcSuite] = useState(false);
  const [showLatencyReport, setShowLatencyReport] = useState(false);
  const [showSecuritySyncSuite, setShowSecuritySyncSuite] = useState(false);
  const [dbStatus, setDbStatus] = useState<'ok' | 'error'>('ok');
  const [xrayLogs, setXrayLogs] = useState<{time: string, msg: string, type: 'info'|'success'|'error'|'warn'}[]>([]);

  const tapCount = useRef(0);
  const tapTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dbErrorNotified = useRef(false);

  const ref_sessaoId = useRef<string | null>(null);
  const fuelHistoryRef = useRef<number[]>([]);
  const appState = useRef(AppState.currentState);
  const [faultCount, setFaultCount] = useState(glob_faultsCount);

  const lastBatteryAlertTime = useRef<number>(0);

  const [carroConfigurado, setCarroConfigurado] = useState({
    id: '', marca: '', veiculo: '', ano: '', motor: '', km: '0'
  });

  const [virtualOdometro, setVirtualOdometro] = useState({
    offset: 0, lastObdKm: 0, isCalibrated: false
  });

  const [showKmModal, setShowKmModal] = useState(false);
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [kmObdRaw, setKmObdRaw] = useState(0);
  const [kmInput, setKmInput] = useState("");
  const [isResetDetected, setIsResetDetected] = useState(false);
  const resetNotificadoRef = useRef(false);

  const [pillConfig, setPillConfig] = useState({ message: '', type: 'info' });
  const pillTranslateY = useSharedValue(-150);
  const headerGlow = useSharedValue(0);

  useKeepAwake();

  const dispararAlerta = async (titulo: string, mensagem: string) => {
    await Notifications.scheduleNotificationAsync({
      content: { title: titulo, body: mensagem, sound: true },
      trigger: null,
    });
  };

  const showPill = (message: string, type: 'success' | 'error' | 'info') => {
    setPillConfig({ message, type });
    pillTranslateY.value = withSpring(50, { damping: 15, stiffness: 100 });
    setTimeout(() => { pillTranslateY.value = withTiming(-150, { duration: 500 }); }, 4000);
  };

  const pillStyle = useAnimatedStyle(() => ({ transform: [{ translateY: pillTranslateY.value }] }));
  const headerGlowStyle = useAnimatedStyle(() => ({ opacity: headerGlow.value }));

  const logXRay = useCallback((msg: string, type: 'info'|'success'|'error'|'warn' = 'info') => {
    const time = new Date().toLocaleTimeString(locale, { hour12: false });
    setXrayLogs(prev => {
      const newLogs = [{ time, msg, type }, ...prev];
      return newLogs.slice(0, 50);
    });
  }, [locale]);

  const handleSecretTap = () => {
    tapCount.current += 1;
    if (tapTimeout.current) clearTimeout(tapTimeout.current);

    tapTimeout.current = setTimeout(() => { tapCount.current = 0; }, 1500);

    if (tapCount.current === 7) {
      setDevMode(prev => {
        const nextState = !prev;
        AsyncStorage.setItem(DEV_MODE_STORAGE_KEY, nextState ? '1' : '0').catch(() => {});
        showPill(nextState ? t('modoDevAtivado') : t('modoDevDesativado'), "info");
        if (nextState) logXRay("Debug Session Started (Admin / H01, H03 & H04 Unlocked).", "warn");
        return nextState;
      });
      tapCount.current = 0;
    }
  };

  const sendHomeCommand = async (command: string, isReconnect = false): Promise<string> => {
    const res = await sendObdCommand({
      command,
      sessionId: ref_sessaoId.current,
      isReconnect,
      source: isReconnect ? 'home_init' : 'home_5000ms',
      timeoutMs: 2500,
    });
    return res.raw;
  };

  useEffect(() => {
    ref_sessaoId.current = null;
    setIsActive(false);
    AsyncStorage.setItem(DEV_MODE_STORAGE_KEY, '0').catch(() => {});
    async function setupApp() {
      try {
        if (!user?.uid || isAccountLoading) return;
        const veiculoSalvo = await obterVeiculoLocal(user.uid);
        if (!veiculoSalvo) {
          router.replace('/(auth)/cadastro' as any);
          return;
        }
        await AsyncStorage.multiSet([
          ['@veiculo_cadastrado', JSON.stringify(veiculoSalvo)],
          ['@veiculo_cadastrado_uid', user.uid],
        ]);
        setCarroConfigurado(veiculoSalvo);

        let kmInicialOffline = Number(veiculoSalvo.km);
        let odoParsed = {
          offset: Number(veiculoSalvo.odometroOffset ?? 0),
          lastObdKm: Number(veiculoSalvo.ultimoObdKm ?? 0),
          isCalibrated: Boolean(veiculoSalvo.odometroCalibrado),
        };
        const savedOdo = await AsyncStorage.getItem(`@virtual_odometro:${user.uid}`);
        if (!odoParsed.isCalibrated && savedOdo) {
          const legacyOdo = JSON.parse(savedOdo);
          if (legacyOdo?.isCalibrated) {
            odoParsed = legacyOdo;
            await atualizarOdometroVeiculoLocal(
              user.uid, veiculoSalvo.id, Number(legacyOdo.offset ?? 0),
              Number(legacyOdo.lastObdKm ?? 0), true,
            );
          }
          await AsyncStorage.removeItem(`@virtual_odometro:${user.uid}`);
        }
        setVirtualOdometro(odoParsed);
        if (odoParsed.isCalibrated && odoParsed.lastObdKm > 0) {
          kmInicialOffline = odoParsed.offset + odoParsed.lastObdKm;
          setKmObdRaw(odoParsed.lastObdKm);
        }

        setTelemetry(prev => ({ ...prev, kmTotal: kmInicialOffline }));
        headerGlow.value = withTiming(1, { duration: 800 });

        await Notifications.requestPermissionsAsync();
        if (Platform.OS === 'android' && Platform.Version >= 31) {
          await PermissionsAndroid.requestMultiple([
            PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
            PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
            PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
          ]);
        }

        const { OBDBluetooth } = NativeModules;
        let deveReconectar = false;
        try {
          await OBDBluetooth.pauseBackgroundPolling(true);
          const checkConnection = await sendHomeCommand("AT", true);
          const connStr = String(checkConnection || "").toUpperCase();
          if (connStr && !connStr.includes("ERR") && !connStr.includes("TIMEOUT") && !connStr.includes("INCOMPLETO")) {
            if (veiculoSalvo.id) {
              const sessoes: any = await obterResumoSessoes(user.uid, veiculoSalvo.id);
              if (sessoes && sessoes.length > 0) {
                ref_sessaoId.current = sessoes[0].id;
              } else {
                ref_sessaoId.current = await iniciarSessaoLocal(user.uid, veiculoSalvo.id, "ISO_15765-4");
              }
            }
            showPill(t('conexaoSincronizada'), "success");
            await sincronizarOdometroComEcu();
            await verificarFalhasEcu();
          } else {
            deveReconectar = true;
          }
        } catch (e) {
          deveReconectar = true;
        } finally {
          await OBDBluetooth.pauseBackgroundPolling(false).catch(() => {});
        }

        if (deveReconectar) {
          tentarConexaoAutomatica(veiculoSalvo.id);
        } else {
          setIsActive(true);
        }
      } catch (e) {}
    }
    const setupTimer = setTimeout(setupApp, 100);

    const subscription = AppState.addEventListener('change', nextAppState => {
      appState.current = nextAppState;
      if (nextAppState === 'background' || nextAppState === 'inactive') {
        const sessaoSegura = ref_sessaoId.current || "";
        const usuarioSeguro = user?.uid || "";
        try { NativeModules.OBDBluetooth.pauseBackgroundPollingWithSession(false, sessaoSegura, usuarioSeguro); } catch (e) {}
      } else if (nextAppState === 'active') {
        try { NativeModules.OBDBluetooth.pauseBackgroundPolling(true); } catch (e) {}
      }
    });

    return () => {
      clearTimeout(setupTimer);
      subscription.remove();
    };
  }, [user?.uid, isAccountLoading]);

  useEffect(() => {
    const responseListener = Notifications.addNotificationResponseReceivedListener(response => {
      const rota = response.notification.request.content.data?.route;
      if (rota) {
        router.push(rota as any);
      } else {
        router.push('/scanner' as any);
      }
    });

    return () => {
      responseListener.remove();
    };
  }, []);

  function contarErrosDTC(response: string): number {
    if (!response) return glob_faultsCount;
    const parsed = parseDtcResponse(String(response));
    if (parsed.status === 'OK') return parsed.codes.length;
    if (parsed.status === 'NO_DATA') return 0;
    return glob_faultsCount;
  }

  async function verificarFalhasEcu(notificarSeSubir = false) {
    try {
      if (devMode) logXRay("Escaneando Central (ECU) por falhas pendentes...", "info");
      const falhasResp = await sendHomeCommand("03", false);
      const currentErrors = contarErrosDTC(falhasResp);

      if (notificarSeSubir && currentErrors > 0) {
        const agora = Date.now();
        const ehNovoErro = currentErrors > glob_faultsCount;
        const cooldownExpirou = (agora - glob_lastDtcAlertTime) > COOLDOWN_MESMO_ERRO;

        if (ehNovoErro || cooldownExpirou) {
          logXRay(`DTC Detectado! A ECU reportou ${currentErrors} falha(s). (Push gerenciado pelo Native Service)`, "warn");
          if (ehNovoErro && ref_sessaoId.current && user?.uid) {
            await salvarFalhaDTCLocal(user.uid, ref_sessaoId.current, "UNSCANNED_DTC", t('falhaGenericaDtc'), t('sistemaInjecaoEcu'), "warning");
          }
        }
      }

      setFaultCount(currentErrors);
      glob_faultsCount = currentErrors;
    } catch (e) {}
  }

  async function sincronizarOdometroComEcu() {
    try {
      if (!user?.uid) return;
      const veiculoReal: any = await obterVeiculoLocal(user.uid) ?? carroConfigurado;
      const odoReal = {
        offset: Number(veiculoReal.odometroOffset ?? virtualOdometro.offset),
        lastObdKm: Number(veiculoReal.ultimoObdKm ?? virtualOdometro.lastObdKm),
        isCalibrated: Boolean(veiculoReal.odometroCalibrado ?? virtualOdometro.isCalibrated),
      };

      if (devMode) logXRay("Sincronizando Odômetro Virtual com VSS da ECU...", "info");
      const respostaObd = await sendHomeCommand('0131', false);
      const respLimpa = String(respostaObd || "").replace(/[\s>]/g, "").toUpperCase();
      const respostaValida = respLimpa.includes("4131");

      let obdRawValue = respostaValida ? parseHex(respostaObd, "31") : -1;

      if (!respostaValida || obdRawValue < 0) {
        if (odoReal.isCalibrated && odoReal.lastObdKm > 0) return;
        obdRawValue = 16556;
      }
      setKmObdRaw(obdRawValue);

      if (!odoReal.isCalibrated) {
        setIsResetDetected(false);
        setKmInput(veiculoReal.km);
        setShowKmModal(true);
      } else if (obdRawValue < odoReal.lastObdKm) {
        if (!resetNotificadoRef.current) {
          resetNotificadoRef.current = true;
          const kmAtualSalvo = odoReal.offset + odoReal.lastObdKm;
          setIsResetDetected(true);
          setKmInput(kmAtualSalvo.toString());
          setShowKmModal(true);
          showPill(t('resetEcuPill'), "error");
          await dispararAlerta(
            t('recalibracaoNecessaria'),
            t('recalibracaoNotifDesc')
          );
          if (devMode) logXRay(`Reset do odômetro da ECU detectado (era ${odoReal.lastObdKm}km, caiu para ${obdRawValue}km).`, "warn");
        }
        return;
      } else {
        resetNotificadoRef.current = false;
        setIsResetDetected(false);
        const kmRealCalculado = odoReal.offset + obdRawValue;
        setTelemetry(prev => ({ ...prev, kmTotal: kmRealCalculado }));
        const odoDataAtualizado = { ...odoReal, lastObdKm: obdRawValue };
        if (obdRawValue !== odoReal.lastObdKm) {
          await atualizarOdometroVeiculoLocal(user.uid, veiculoReal.id, odoReal.offset, obdRawValue, odoReal.isCalibrated);
        }
        setVirtualOdometro(odoDataAtualizado);
        if (devMode) logXRay(`Odômetro calibrado e gravado localmente: ${kmRealCalculado}km`, "success");

        if (Math.abs(kmRealCalculado - Number(veiculoReal.km ?? 0)) >= 1) {
          await atualizarQuilometragemVeiculoLocal(user.uid, veiculoReal.id, kmRealCalculado);
          const updatedVehicle = { ...veiculoReal, km: String(kmRealCalculado) };
          setCarroConfigurado(updatedVehicle);
          await AsyncStorage.setItem('@veiculo_cadastrado', JSON.stringify(updatedVehicle));
        }
      }
    } catch (e) {}
  }

  async function tentarConexaoAutomatica(veiculoParamId?: string) {
    let obdBluetooth: any = null;
    let backgroundPollingPaused = false;
    try {
      const targetVehicleId = veiculoParamId || carroConfigurado.id;
      const { OBDBluetooth } = NativeModules;

      setIsConnecting(true);
      showPill(t('conectando'), "info");
      logXRay("Escaneando dispositivos Bluetooth pareados...", "info");

      if (Platform.OS === 'android' && Platform.Version >= 31) {
        const granted = await PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN, PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        ]);
        if (granted['android.permission.BLUETOOTH_CONNECT'] !== PermissionsAndroid.RESULTS.GRANTED) {
          showPill(t('permissaoBtNegada'), "error");
          logXRay("Permissões Bluetooth não concedidas pelo sistema Android.", "error");
          setIsConnecting(false);
          return;
        }
      }

      const enabled = await RNBluetoothClassic.isBluetoothEnabled();
      if (!enabled) {
        showPill(t('btDesativado'), "error");
        logXRay("Hardware Bluetooth do smartphone está desligado.", "error");
        setIsConnecting(false);
        return;
      }

      const paired = await RNBluetoothClassic.getBondedDevices();
      const obdDevice = paired.find(d => d.name.toUpperCase().includes("OBD") || d.name.toUpperCase().includes("ELM") || d.name.toUpperCase().includes("V-LINK"));

      if (obdDevice) {
        logXRay(`Adaptador compatível encontrado: ${obdDevice.name} [${obdDevice.address}]`, "info");
        logXRay("Abrindo socket de comunicação RFCOMM...", "info");
        obdBluetooth = OBDBluetooth;

        await OBDBluetooth.pauseBackgroundPolling(true);
        try {
          await OBDBluetooth.connect(obdDevice.address);
        } catch (e: any) {
          showPill(t('buscandoSinal'), "info");
          logXRay("Falha ao abrir socket. Adaptador fora de alcance ou desligado.", "warn");
          setIsConnecting(false);
          const delayRec = appState.current === 'active' ? 5000 : 60000;
          setTimeout(() => tentarConexaoAutomatica(targetVehicleId), delayRec);
          return;
        }

        if (targetVehicleId) {
          const sessoes: any = user?.uid ? await obterResumoSessoes(user.uid, targetVehicleId) : [];
          if (sessoes && sessoes.length > 0) ref_sessaoId.current = sessoes[0].id;
          else if (user?.uid) ref_sessaoId.current = await iniciarSessaoLocal(user.uid, targetVehicleId, "ISO_15765-4");
        }

        showPill(t('conectadoObdSucesso'), "success");
        logXRay("Handshake serial estabelecido com o veículo.", "success");

        try {
          logXRay("Injetando comandos de inicialização (ATZ, ATE0, ATSP0)...", "info");
          await sendHomeCommand("ATZ", true);
          await new Promise(resolve => setTimeout(resolve, 1000));
          await sendHomeCommand("ATE0", true);
          await sendHomeCommand("ATSP0", true);
          await sendHomeCommand("0100", true);
          await new Promise(resolve => setTimeout(resolve, 1000));
          logXRay("Protocolos de telemetria configurados.", "success");

          await sincronizarOdometroComEcu();
          await verificarFalhasEcu(false);
          setIsActive(true);

          setTimeout(async () => {
            try {
              const isBateriaLivre = await OBDBluetooth.verificarEsolicitarBateriaLivre();
              if (!isBateriaLivre) {
                Alert.alert(
                  t('permissaoNecessaria'),
                  t('bateriaLivreDesc'),
                  [{ text: t('entendi'), onPress: () => console.log("Usuário redirecionado.") }],
                  { cancelable: false }
                );
                logXRay("Solicitação de permissão de bateria (Doze Mode) exibida.", "warn");
              }
            } catch (e) {
              logXRay("Aviso: Módulo de verificação de bateria não suportado.", "warn");
            }
          }, 1500);

        } catch (erroLeitura) {
          setIsActive(false);
          ref_sessaoId.current = null;
          showPill(t('falhaInitEcu'), "error");
          logXRay("Erro nos comandos AT. A injeção eletrônica recusou a conexão.", "error");

          const delayRec = appState.current === 'active' ? 5000 : 60000;
          setTimeout(() => tentarConexaoAutomatica(targetVehicleId), delayRec);
        }
      } else {
        showPill(t('nenhumScannerPareado'), "error");
        logXRay("Adaptador ELM327 não consta na lista de pareados do celular.", "error");
      }
    } catch (error: any) {
      showPill(`${t('erroConexao')} ${error.message}`, "error");
    } finally {
      if (backgroundPollingPaused && obdBluetooth) {
        await obdBluetooth.pauseBackgroundPolling(false).catch(() => {});
      }
      setIsConnecting(false);
    }
  }

  function parseHex(response: string, pid: string): number {
    if (!response) return 0;
    const strResp = String(response).replace(/[\s>]/g, "").toUpperCase();
    if (strResp.includes("ERROR") || strResp.includes("NODATA") || strResp.includes("SEARCHING") || strResp.includes("TIMEOUT")) return 0;

    const target = "41" + pid;
    const index = strResp.indexOf(target);
    if (index !== -1) {
      const dataHex = strResp.substring(index + 4);
      try {
        if (pid === "0C" && dataHex.length >= 4) {
          const A = parseInt(dataHex.substring(0, 2), 16);
          const B = parseInt(dataHex.substring(2, 4), 16);
          return Math.round(((A * 256) + B) / 4);
        } else if (pid === "0D" && dataHex.length >= 2) return parseInt(dataHex.substring(0, 2), 16);
        else if (pid === "05" && dataHex.length >= 2) return parseInt(dataHex.substring(0, 2), 16) - 40;
        else if (pid === "2F" && dataHex.length >= 2) {
          const A = parseInt(dataHex.substring(0, 2), 16);
          return Math.round((A * 100) / 255);
        } else if (pid === "31" && dataHex.length >= 4) {
          const A = parseInt(dataHex.substring(0, 2), 16);
          const B = parseInt(dataHex.substring(2, 4), 16);
          return (A * 256) + B;
        }
      } catch (e) { return 0; }
    }
    return 0;
  }

  useFocusEffect(
    useCallback(() => {
      let loopLento: ReturnType<typeof setTimeout>;
      let isFocused = true;
      let slowCycleCounter = 0;
      let falhasDeComunicacao = 0;
      let transitionDelay: ReturnType<typeof setTimeout>;

      const safeSave = async (sid: string, pid: string, val: number, unit: string) => {
        try {
          if (user?.uid) await salvarLeituraTelemetria(user.uid, sid, pid, val, unit);
          if (dbErrorNotified.current) {
            dbErrorNotified.current = false;
            setDbStatus('ok');
            logXRay("I/O Recuperado. Gravação no SQLite restabelecida.", "success");
          }
          if (devMode && dbStatus === 'ok' && pid === "010C") {
            logXRay(`PID [${pid}] lido com sucesso. Gravado localmente.`, "success");
          }
        } catch (e) {
          if (!dbErrorNotified.current) {
            dbErrorNotified.current = true;
            setDbStatus('error');
            logXRay("Falha de I/O no SQLite. Dados não salvos neste ciclo.", "error");
          }
        }
      };

      const resgatarSessao = async () => {
        try {
          let vId = carroConfigurado.id;
          if (!vId && user?.uid) vId = (await obterVeiculoLocal(user.uid))?.id ?? '';
          if (!vId || !user?.uid) return;

          const sessoes: any = await obterResumoSessoes(user.uid, vId);
          if (sessoes && sessoes.length > 0) {
            ref_sessaoId.current = sessoes[0].id;
          } else {
            ref_sessaoId.current = await iniciarSessaoLocal(user.uid, vId, "ISO_15765-4");
          }
        } catch (error) {
          console.error('[SQLite] Não foi possível abrir a sessão da conta.', error);
        }
      };

      resgatarSessao();

      transitionDelay = setTimeout(() => {
        if (isActive && isFocused) {
          const executarCiclo = async () => {
            if (!isFocused) return;
            if (!ref_sessaoId.current) await resgatarSessao();

            const sID = ref_sessaoId.current;

            try {
              let rpmLido = 0; let tempLida = 0; let fuelLido = 0; let speedLido = 0;
              let currentKmDay = telemetry.kmDay;
              try {
                const viagemSalva = user?.uid ? await AsyncStorage.getItem(`@viagem_atual:${user.uid}`) : null;
                if (viagemSalva) {
                  const val = parseFloat(viagemSalva);
                  if (!isNaN(val)) currentKmDay = val;
                }
              } catch (e) {}

              if (devMode) logXRay("Iniciando pool de leitura de sensores...", "info");

              const respRPM = await sendHomeCommand("010C", false);
              const strRpm = String(respRPM).replace(/\s/g, "").toUpperCase();

              if (!strRpm || strRpm === ">" || strRpm.includes("ERROR") || strRpm.includes("NODATA") || strRpm.includes("TIMEOUT") || !strRpm.includes("410C")) {
                falhasDeComunicacao++;
                if (devMode) logXRay(`Sinal vazio ou corrompido recebido. Tentativa falha #${falhasDeComunicacao}`, "warn");
              } else {
                falhasDeComunicacao = 0;
                rpmLido = parseHex(respRPM, "0C");
                if (rpmLido >= 0 && sID && user?.uid) await safeSave(sID, "010C", rpmLido, "RPM");
              }

              if (falhasDeComunicacao >= 3) {
                throw new Error("ECU_SLEEP");
              }

              try {
                const respTemp = await sendHomeCommand("0105", false);
                tempLida = parseHex(respTemp, "05");
                if (tempLida > 0 && sID) {
                  if (user?.uid) await safeSave(sID, "0105", tempLida, "°C");
                }
              } catch (e: any) {}

              try {
                const respSpeed = await sendHomeCommand("010D", false);
                speedLido = parseHex(respSpeed, "0D");
                if (speedLido >= 0 && !String(respSpeed).includes("ERROR") && !String(respSpeed).includes("TIMEOUT") && !String(respSpeed).includes("NODATA")) {
                  const deltaHours = 5000 / 3600000;
                  currentKmDay += speedLido * deltaHours;
                  if (user?.uid) AsyncStorage.setItem(`@viagem_atual:${user.uid}`, currentKmDay.toString()).catch(() => {});

                  if (speedLido > 0 && sID && user?.uid) await safeSave(sID, "010D", speedLido, "km/h");
                }
              } catch (e) {}

              try {
                if (speedLido < 10 || fuelHistoryRef.current.length === 0) {
                  const respFuel = await sendHomeCommand("012F", false);
                  const rawFuel = parseHex(respFuel, "2F");
                  if (rawFuel > 0) {
                    fuelLido = rawFuel;
                    if (sID && user?.uid) await safeSave(sID, "012F", fuelLido, "%");
                  }
                }
              } catch (e) {}

              let voltLido = 0;
              let statusBat = "batDesconhecido";
              try {
                const respVolt = await sendHomeCommand("ATRV", false);
                const match = String(respVolt).match(/[\d\.]+/);
                if (match) {
                  voltLido = parseFloat(match[0]);
                }
              } catch (e) {}

              if (voltLido === 0) voltLido = 12.6;

              if (voltLido >= 13.5) statusBat = "batCarregando";
              else if (voltLido >= 12.0 && voltLido <= 13.4) statusBat = "batIdeal";
              else if (voltLido < 12.0) statusBat = "batFraca";

              if (sID && user?.uid) await safeSave(sID, "ATRV", voltLido, "V");
              setBatteryStatus(statusBat);

              setTelemetry(prev => ({
                ...prev,
                rpm: rpmLido > 0 ? rpmLido : prev.rpm,
                volt: voltLido,
                fuel: fuelLido > 0 ? fuelLido / 100 : prev.fuel,
                temp: tempLida > 0 ? tempLida : prev.temp,
                kmDay: parseFloat(currentKmDay.toFixed(1))
              }));

              if (sID && user?.uid) {
                await atualizarDistanciaSessaoLocal(user.uid, sID, Math.round(currentKmDay * 1000));
              }

              slowCycleCounter++;
              if (slowCycleCounter >= 2) {
                slowCycleCounter = 0;
                await sincronizarOdometroComEcu();
                await verificarFalhasEcu(true);
              }

            } catch (error: any) {
              setIsActive(false);
              ref_sessaoId.current = null;
              falhasDeComunicacao = 0;

              if (error.message === "ECU_SLEEP") {
                showPill(t('comunicacaoPerdida'), "error");
                logXRay("A ECU parou de enviar dados. Adaptador ligado, mas injeção desligada.", "error");
              } else {
                showPill(t('btInterrompido'), "error");
                logXRay("Desconexão crítica de hardware. RFCOMM Socket destruído.", "error");
              }

              const delayRec = appState.current === 'active' ? 5000 : 60000;
              setTimeout(() => tentarConexaoAutomatica(), delayRec);
            }

            if (isFocused && isActive) {
              loopLento = setTimeout(executarCiclo, 5000);
            }
          };

          executarCiclo();
        }
      }, 600);

      return () => {
        isFocused = false;
        if (transitionDelay) clearTimeout(transitionDelay);
        if (loopLento) clearTimeout(loopLento);
      };
    }, [isActive, devMode, dbStatus, user?.uid, carroConfigurado.id])
  );

  const calibrarOdometroVirtual = async () => {
    try {
      const painelKmInformado = Number(kmInput);
      if (isNaN(painelKmInformado) || painelKmInformado <= 0) {
        showPill(t('kmInvalido'), "error");
        return;
      }
      const baseObd = isResetDetected
        ? kmObdRaw
        : (kmObdRaw > 0 ? kmObdRaw : virtualOdometro.lastObdKm);
      const novoOffset = painelKmInformado - baseObd;
      const dadosOdometro = { offset: novoOffset, lastObdKm: baseObd, isCalibrated: true };

      const veiculoAtualizado = { ...carroConfigurado, km: painelKmInformado.toString() };
      if (!user?.uid || !carroConfigurado.id) return;
      await atualizarQuilometragemVeiculoLocal(user.uid, carroConfigurado.id, painelKmInformado);
      await atualizarOdometroVeiculoLocal(user.uid, carroConfigurado.id, novoOffset, baseObd, true);
      await AsyncStorage.multiSet([
        ['@veiculo_cadastrado', JSON.stringify(veiculoAtualizado)],
        ['@veiculo_cadastrado_uid', user.uid],
      ]);

      setCarroConfigurado(veiculoAtualizado);
      setVirtualOdometro(dadosOdometro);
      setTelemetry(prev => ({ ...prev, kmTotal: painelKmInformado }));
      resetNotificadoRef.current = false;
      setIsResetDetected(false);
      setShowKmModal(false);
      setShowDetailsModal(false);
      showPill(t('odometroCalibradoSucesso'), "success");
    } catch (error) {}
  };

  const metricTile = (
    label: string,
    icon: keyof typeof MaterialIcons.glyphMap,
    value: string,
    unit: string,
    color: string,
    route: string,
  ) => (
    <Pressable
      key={label}
      onPress={() => router.push(route as any)}
      style={({ pressed }) => [styles.metricCard, { backgroundColor: cardColor, borderColor }, pressed && { opacity: 0.75 }]}
    >
      <View style={styles.metricTopRow}>
        <MaterialIcons name={icon} size={17} color={isActive ? color : subTextColor} />
        <Text style={[styles.metricLabel, { color: subTextColor }]}>{label}</Text>
      </View>
      <View style={styles.metricValueRow}>
        <Text style={[styles.metricValue, { color: textColor }]}>{value}</Text>
        <Text style={[styles.metricUnit, { color: subTextColor }]}>{unit}</Text>
      </View>
    </Pressable>
  );

  return (
    <ScreenContainer containerClassName="" style={{ backgroundColor: bgColor }} edges={["top", "left", "right"]}>
      <Animated.View style={[styles.pillContainer, pillStyle, pillConfig.type === 'error' ? styles.pillError : pillConfig.type === 'success' ? styles.pillSuccess : styles.pillInfo]}>
        <MaterialIcons name={pillConfig.type === 'error' ? 'error-outline' : pillConfig.type === 'success' ? 'check-circle' : 'bluetooth-searching'} size={20} color="#FFF" />
        <Text style={styles.pillText}>{pillConfig.message}</Text>
      </Animated.View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Pressable onPress={handleSecretTap}>
          <HealthCarHeader />
        </Pressable>

        <View style={styles.hero}>
          <Text style={[styles.heroTitle, { color: textColor }]}>{t('heroTitulo')}</Text>
          <Text style={[styles.heroSubtitle, { color: subTextColor }]}>{t('heroSubtitulo')}</Text>
        </View>

        <Pressable
          onPress={() => router.push('/(auth)/cadastro' as any)}
          style={({ pressed }) => [styles.vehicleCard, { backgroundColor: cardColor, borderColor }, pressed && { opacity: 0.78 }]}
        >
          <View style={[styles.vehicleIcon, { backgroundColor: '#09111E', padding: 3, overflow: 'hidden' }]}>
            <Image
              source={require('../../../assets/images/icon.png')}
              style={{ width: '100%', height: '100%' }}
              resizeMode="contain"
            />
          </View>
          <View style={styles.vehicleInfo}>
            <Text style={styles.eyebrow}>{t('dadosVeiculoEyebrow')}</Text>
            <Text style={[styles.vehicleTitle, { color: textColor }]} numberOfLines={1}>
              {carroConfigurado.marca
                ? `${carroConfigurado.marca} ${carroConfigurado.veiculo}`.trim()
                : t('veiculoCadastrado')}
            </Text>
            <Text style={[styles.vehicleSubtitle, { color: subTextColor }]}>{t('toqueConferirInfo')}</Text>
          </View>
          <MaterialIcons name="chevron-right" size={22} color={subTextColor} />
        </Pressable>

        <View style={[styles.connectionCard, { backgroundColor: cardColor, borderColor }]}>
          <View style={styles.connectionHeading}>
            <View style={[styles.statusDot, isActive ? styles.statusDotActive : { backgroundColor: isDark ? '#667085' : '#94A3B8' }]} />
            <Text style={[styles.connectionStatus, { color: textColor }]}>
              {isActive ? t('sistemaOnline') : isConnecting ? t('conectando') : t('modoOffline')}
            </Text>
            {isActive && <Text style={styles.connectionLive}>{t('aoVivo')}</Text>}
          </View>
          <Text style={[styles.connectionDescription, { color: subTextColor }]}>
            {isActive ? t('connDescOnline') : t('connDescOffline')}
          </Text>
          <Pressable
            onPress={() => isActive ? router.push('/tempo-real' as any) : tentarConexaoAutomatica()}
            disabled={isConnecting}
            style={({ pressed }) => [styles.primaryAction, pressed && { opacity: 0.82 }, isConnecting && { opacity: 0.65 }]}
          >
            <MaterialIcons name={isActive ? 'speed' : 'bluetooth'} size={18} color="#04131A" />
            <Text style={styles.primaryActionText}>
              {isConnecting ? t('conectando') : isActive ? t('abrirPainelTempoReal') : t('conectarVeiculo')}
            </Text>
          </Pressable>
        </View>

        <View style={styles.sectionHeading}>
          <Text style={[styles.sectionTitle, { color: textColor }]}>{t('dadosDoVeiculo')}</Text>
          <Text style={[styles.sectionHint, { color: subTextColor }]}>{isActive ? t('atualizadosObd') : t('disponiveisAposConexao')}</Text>
        </View>
        <View style={styles.metricGrid}>
          {metricTile(t('temperatura'), 'thermostat', isActive && telemetry.temp > 0 ? `${telemetry.temp}` : '--', '°C', telemetry.temp > 100 ? '#FF6677' : '#00B4FF', '/detalhes/temperatura')}
          {metricTile('RPM', 'speed', isActive && telemetry.rpm > 0 ? `${Math.round(telemetry.rpm)}` : '--', 'rpm', '#00B4FF', '/detalhes/rpm')}
          {metricTile(t('combustivel'), 'local-gas-station', isActive ? `${Math.round(telemetry.fuel * 100)}` : '--', '%', '#00B4FF', '/detalhes/combustivel')}
          {metricTile(t('bateria'), 'battery-charging-full', isActive ? `${telemetry.volt}` : '--', 'V', '#00B4FF', '/detalhes/bateria')}
        </View>

        <Pressable
          onPress={() => setShowDetailsModal(true)}
          style={({ pressed }) => [styles.mileageCard, { backgroundColor: cardColor, borderColor }, pressed && { opacity: 0.78 }]}
        >
          <View style={styles.mileageIcon}><MaterialIcons name="speed" size={19} color="#00B4FF" /></View>
          <View style={styles.mileageInfo}>
            <Text style={[styles.mileageTitle, { color: textColor }]}>{t('quilometragem')}</Text>
            <View style={styles.mileageNumbers}>
              <Text style={[styles.mileageValue, { color: textColor }]}>{telemetry.kmTotal.toLocaleString(locale)} <Text style={styles.mileageUnit}>km</Text></Text>
              <Text style={[styles.mileageToday, { color: subTextColor }]}>{t('hojeLabel')} {telemetry.kmDay.toFixed(1)} km</Text>
            </View>
            <Text style={[styles.mileageHint, { color: subTextColor }]}>{t('toqueCalibrarOdo')}</Text>
          </View>
          <MaterialIcons name="chevron-right" size={22} color={subTextColor} />
        </Pressable>

        <View style={styles.sectionHeading}>
          <Text style={[styles.sectionTitle, { color: textColor }]}>{t('acessoRapido')}</Text>
        </View>
        <Pressable
          onPress={() => router.push('/scanner' as any)}
          style={({ pressed }) => [styles.quickCard, { backgroundColor: cardColor, borderColor }, pressed && { opacity: 0.78 }]}
        >
          <View style={styles.quickIcon}><MaterialIcons name="center-focus-weak" size={20} color="#00B4FF" /></View>
          <View style={styles.quickInfo}>
            <Text style={[styles.quickTitle, { color: textColor }]}>{t('scannerFalhas')}</Text>
            <Text style={[styles.quickSubtitle, { color: subTextColor }]}>{t('scannerFalhasSub')}</Text>
          </View>
          <MaterialIcons name="chevron-right" size={22} color={subTextColor} />
        </Pressable>
        <Pressable
          onPress={() => router.push('/manutencao' as any)}
          style={({ pressed }) => [styles.quickCard, { backgroundColor: cardColor, borderColor }, pressed && { opacity: 0.78 }]}
        >
          <View style={styles.quickIcon}><MaterialIcons name="build" size={20} color="#00B4FF" /></View>
          <View style={styles.quickInfo}>
            <Text style={[styles.quickTitle, { color: textColor }]}>{t('manutencao')}</Text>
            <Text style={[styles.quickSubtitle, { color: subTextColor }]}>{t('manutencaoQuickSub')}</Text>
          </View>
          <MaterialIcons name="chevron-right" size={22} color={subTextColor} />
        </Pressable>

        <View style={styles.chartSection}>
          <FuelChart onPress={() => router.push('/detalhes/consumo' as any)} />
        </View>

        {/* TELA DE RAIO-X DO SISTEMA (Aparece apenas no Modo Dev - 7 toques no topo) */}
        {devMode && (
          <View style={{ marginTop: 20, marginBottom: 20, marginHorizontal: 20 }}>
            <View style={styles.xrayHeader}>
              <MaterialCommunityIcons name="monitor-dashboard" size={16} color="#00B4FF" />
              <Text style={styles.xrayTitle}>{t('raioXSistema')}</Text>
            </View>
            <ScrollView style={[styles.xrayScroll, { maxHeight: 170 }]} nestedScrollEnabled={true}>
              {xrayLogs.map((log, i) => (
                <Text key={i} style={[styles.xrayText, log.type === 'error' ? { color: '#FF3D57' } : log.type === 'success' ? { color: '#00E676' } : log.type === 'warn' ? { color: '#FFB300' } : { color: '#475569' }]}>
                  [{log.time}] {log.msg}
                </Text>
              ))}
            </ScrollView>

            {/* Ferramentas Administrativas liberadas junto ao Raio-X (H01, H03 e H04) */}
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
              <Pressable
                onPress={() => {
                  logXRay('Abrindo Bateria de Testes DTC (Simulador H01)...', 'info');
                  setShowDtcSuite(true);
                }}
                style={({ pressed }) => [
                  {
                    flex: 1,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    backgroundColor: '#00B4FF',
                    paddingVertical: 12,
                    paddingHorizontal: 10,
                    borderRadius: 12,
                  },
                  pressed && { opacity: 0.8 },
                ]}
              >
                <MaterialCommunityIcons name="flask-outline" size={17} color="#04131A" />
                <Text style={{ color: '#04131A', fontSize: 11, fontWeight: '800' }}>
                  Bateria de Testes DTC
                </Text>
              </Pressable>

              <Pressable
                onPress={() => router.push('/scanner' as any)}
                style={({ pressed }) => [
                  {
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    backgroundColor: cardColor,
                    borderWidth: 1,
                    borderColor: '#00B4FF',
                    paddingVertical: 12,
                    paddingHorizontal: 12,
                    borderRadius: 12,
                  },
                  pressed && { opacity: 0.8 },
                ]}
              >
                <MaterialIcons name="center-focus-weak" size={17} color="#00B4FF" />
                <Text style={{ color: '#00B4FF', fontSize: 11, fontWeight: '700' }}>
                  Scanner
                </Text>
              </Pressable>
            </View>

            <Pressable
              onPress={() => {
                logXRay('Abrindo Relatório de Latência e PIDs (H03)...', 'info');
                setShowLatencyReport(true);
              }}
              style={({ pressed }) => [
                {
                  marginTop: 10,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  backgroundColor: cardColor,
                  borderWidth: 1,
                  borderColor: '#00B4FF',
                  paddingVertical: 11,
                  paddingHorizontal: 12,
                  borderRadius: 12,
                },
                pressed && { opacity: 0.8 },
              ]}
            >
              <MaterialCommunityIcons name="timer-outline" size={17} color="#00B4FF" />
              <Text style={{ color: '#00B4FF', fontSize: 11, fontWeight: '800' }}>
                Relatório de Latência e PIDs (H03)
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                logXRay('Abrindo Bateria de Testes Segurança e Sync (H04)...', 'info');
                setShowSecuritySyncSuite(true);
              }}
              style={({ pressed }) => [
                {
                  marginTop: 10,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  backgroundColor: cardColor,
                  borderWidth: 1,
                  borderColor: '#00E676',
                  paddingVertical: 11,
                  paddingHorizontal: 12,
                  borderRadius: 12,
                },
                pressed && { opacity: 0.8 },
              ]}
            >
              <MaterialCommunityIcons name="shield-check-outline" size={17} color="#00E676" />
              <Text style={{ color: '#00E676', fontSize: 11, fontWeight: '800' }}>
                Segurança e Sync (H04)
              </Text>
            </Pressable>
          </View>
        )}
      </ScrollView>

      <Modal visible={showKmModal} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={[styles.modalBox, { backgroundColor: cardColor, borderColor }]}>
            <View style={[styles.modalIconBox, { backgroundColor: isDark ? '#00B4FF11' : '#E0F2FE' }]}><MaterialCommunityIcons name="speedometer" size={32} color="#00B4FF" /></View>
            <Text style={[styles.modalTitle, { color: textColor }]}>{t('calibrarOdometro')}</Text>
            {!virtualOdometro.isCalibrated ? (
              <Text style={[styles.modalText, { color: subTextColor }]}>{t('calibrarDescInicial')}</Text>
            ) : isResetDetected ? (
              <Text style={[styles.modalText, { color: '#FFB300' }]}>{t('calibrarDescReset')}</Text>
            ) : (
              <Text style={[styles.modalText, { color: subTextColor }]}>{t('calibrarDescAjuste')}</Text>
            )}
            <TextInput style={[styles.modalInput, { backgroundColor: iconBgColor, color: textColor, borderColor: '#00B4FF' }]} keyboardType="numeric" value={kmInput} onChangeText={setKmInput} maxLength={7} />
            <View style={styles.modalBtnRow}>
              {virtualOdometro.isCalibrated && (
                <Pressable style={[styles.modalBtnCancel, { borderColor }]} onPress={() => setShowKmModal(false)}>
                  <Text style={[styles.modalBtnCancelText, { color: subTextColor }]}>{t('ignorar')}</Text>
                </Pressable>
              )}
              <Pressable style={styles.modalBtnConfirm} onPress={calibrarOdometroVirtual}>
                <Text style={[styles.modalBtnConfirmText, { color: isDark ? '#0A0A0F' : '#FFFFFF' }]}>{t('sincronizar')}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={showDetailsModal} transparent animationType="slide">
        <Pressable style={styles.modalOverlay} onPress={() => setShowDetailsModal(false)}>
          <Pressable style={[styles.modalBottomSheet, { backgroundColor: cardColor, borderColor }]} onPress={(e) => e.stopPropagation()}>
            <View style={styles.bottomSheetHeader}>
              <Text style={[styles.bottomSheetTitle, { color: textColor }]}>{t('detalhesOdometro')}</Text>
              <MaterialCommunityIcons name="engine-outline" size={24} color="#00B4FF" />
            </View>
            <View style={[styles.techDataRow, { borderBottomColor: borderColor }]}>
              <Text style={[styles.techDataLabel, { color: subTextColor }]}>{t('leituraBrutaObd')}</Text>
              <Text style={[styles.techDataValue, { color: textColor }]}>{kmObdRaw.toLocaleString(locale)} km</Text>
            </View>
            <View style={[styles.techDataRow, { borderBottomColor: borderColor }]}>
              <Text style={[styles.techDataLabel, { color: subTextColor }]}>{t('offsetCalibracao')}</Text>
              <Text style={[styles.techDataValue, { color: textColor }]}>{virtualOdometro.offset.toLocaleString(locale)} km</Text>
            </View>
            <View style={[styles.techDataRow, { borderBottomWidth: 0, marginTop: 10 }]}>
              <Text style={[styles.techDataLabel, { color: '#00B4FF', fontWeight: 'bold' }]}>{t('resultadoFinal')}</Text>
              <Text style={[styles.techDataValue, { color: '#00B4FF', fontWeight: 'bold', fontSize: 18 }]}>{telemetry.kmTotal.toLocaleString(locale)} km</Text>
            </View>
            <View style={styles.modalBtnRow}>
              <Pressable style={[styles.modalBtnCancel, { borderColor }]} onPress={() => setShowDetailsModal(false)}>
                <Text style={[styles.modalBtnCancelText, { color: subTextColor }]}>{t('fechar')}</Text>
              </Pressable>
              <Pressable style={[styles.modalBtnConfirm, { backgroundColor: '#FF3D57' }]} onPress={() => { setKmInput(telemetry.kmTotal.toString()); setShowKmModal(true); }}>
                <Text style={[styles.modalBtnConfirmText, { color: '#FFF' }]}>{t('forcarRecalibracao')}</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      <DtcTestSuiteModal visible={showDtcSuite} onClose={() => setShowDtcSuite(false)} />
      <LatencyReportModal visible={showLatencyReport} onClose={() => setShowLatencyReport(false)} />
      <SecuritySyncTestModal visible={showSecuritySyncSuite} onClose={() => setShowSecuritySyncSuite(false)} />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  pillContainer: { position: 'absolute', top: 0, left: 20, right: 20, flexDirection: 'row', alignItems: 'center', padding: 14, borderRadius: 30, zIndex: 100, gap: 10, elevation: 10, shadowColor: "#000", shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.3, shadowRadius: 10 },
  pillInfo: { backgroundColor: '#00B4FF' },
  pillSuccess: { backgroundColor: '#00E676' },
  pillError: { backgroundColor: '#FF3D57' },
  pillText: { color: '#FFF', fontSize: 13, fontWeight: '700', flex: 1 },
  devBadge: { position: "absolute", top: 8, right: 8, backgroundColor: "#FF3D57", paddingHorizontal: 6, paddingVertical: 3, borderRadius: 6, zIndex: 99, elevation: 4 },
  devBadgeText: { fontSize: 7, fontWeight: "900", color: "#FFF", textTransform: "uppercase" },
  scroll: { flex: 1 },
  scrollContent: { paddingBottom: 100, paddingTop: 10 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8 },
  appName: { fontSize: 18, fontWeight: "800", letterSpacing: 2 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 3 },
  statusDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "#1E2235" },
  statusDotActive: { backgroundColor: "#00E676", shadowColor: "#00E676", shadowOffset: { width: 0, height: 0 }, shadowOpacity: 1, shadowRadius: 4, elevation: 4 },
  statusText: { fontSize: 11 },
  carImageContainer: { alignItems: "center", marginHorizontal: 20, marginBottom: 4, position: "relative", marginTop: 12 },
  diagnosticBox: { width: SCREEN_WIDTH - 40, height: 195, borderRadius: 16, borderWidth: 1, alignItems: "center", justifyContent: "center", position: "relative", overflow: "hidden" },
  centralHubOuter: { width: 118, height: 118, borderRadius: 59, borderWidth: 1, alignItems: "center", justifyContent: "center", marginBottom: 14 },
  centralHubInner: { width: 94, height: 94, borderRadius: 47, borderWidth: 1, alignItems: "center", justifyContent: "center", gap: 4, shadowColor: "#000", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.08, shadowRadius: 6, elevation: 2 },
  centralHubStatus: { fontSize: 7, fontWeight: "800", letterSpacing: 0.6, textAlign: "center" },
  diagBadge: { position: "absolute", flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12, borderWidth: 1, shadowColor: "#000", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.12, shadowRadius: 4, elevation: 3, zIndex: 3 },
  diagBadgeText: { fontSize: 10, fontWeight: "700", letterSpacing: 0.5 },
  carLabel: { position: "absolute", bottom: 12, left: 16, zIndex: 3 },
  carModel: { fontSize: 16, fontWeight: "700" },
  carYear: { fontSize: 11 },
  centerSection: { alignItems: "center", paddingVertical: 16 },
  liveButtonsRow: { flexDirection: "row", gap: 10, alignItems: "center", width: "100%", paddingHorizontal: 20 },
  liveActionBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 14, borderRadius: 16, borderWidth: 1 },
  liveActionBtnPrimary: { backgroundColor: "#00B4FF", borderColor: "#00B4FF" },
  liveActionBtnText: { fontSize: 14, fontWeight: "700", textTransform: 'uppercase', letterSpacing: 1 },
  dashboard: { paddingHorizontal: 16, gap: 12, marginBottom: 8, marginTop: 12 },
  kmRow: { flexDirection: "row", borderRadius: 16, borderWidth: 1, overflow: "hidden" },
  kmCard: { flex: 1, padding: 16, alignItems: "center", gap: 2, position: "relative" },
  kmDivider: { width: 1, marginVertical: 12 },
  kmLabel: { fontSize: 10, textTransform: "uppercase", letterSpacing: 0.5, marginTop: 4 },
  kmValue: { fontSize: 26, fontWeight: "700", color: "#00D4FF", fontVariant: ["tabular-nums"], letterSpacing: 1 },
  kmUnit: { fontSize: 11 },
  telemetryGrid: { flexDirection: "row", gap: 10 },
  batteryStatusText: { position: 'absolute', bottom: 10, alignSelf: 'center', fontSize: 10, fontWeight: '700', textTransform: 'uppercase' },
  toolsSection: { paddingHorizontal: 16, marginTop: 0 },
  toolsTitle: { fontSize: 13, fontWeight: "600", textTransform: "uppercase", letterSpacing: 1, marginBottom: 12 },
  toolsGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  toolCard: { flex: 1, minWidth: (SCREEN_WIDTH - 52) / 3 - 4, borderRadius: 16, padding: 14, borderWidth: 1, position: "relative", overflow: "hidden" },
  toolCardPressed: { opacity: 0.7, transform: [{ scale: 0.97 }] },
  toolIcon: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center", marginBottom: 10 },
  toolCardTitle: { fontSize: 12, fontWeight: "600", marginBottom: 3 },
  toolCardSub: { fontSize: 10, lineHeight: 14 },
  headerRight: { flexDirection: "row", alignItems: "center", gap: 12 },
  profileBtn: { padding: 4, borderRadius: 20, borderWidth: 1, borderColor: "#00B4FF44", backgroundColor: "#00B4FF11" },
  xrayContainer: { marginHorizontal: 16, marginTop: 24, borderRadius: 12, borderWidth: 1, height: 220, overflow: 'hidden' },
  xrayHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderBottomWidth: 1, borderBottomColor: '#00B4FF22', backgroundColor: '#0F172A' },
  xrayTitle: { fontSize: 11, fontWeight: '800', color: '#00B4FF', letterSpacing: 1 },
  xrayScroll: { padding: 12 },
  xrayText: { fontSize: 10, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', marginBottom: 4, lineHeight: 16 },
  modalOverlay: { flex: 1, backgroundColor: "rgba(10, 10, 15, 0.7)", justifyContent: "center", alignItems: "center", padding: 20 },
  modalBox: { width: "100%", borderRadius: 24, padding: 24, borderWidth: 1, alignItems: "center", shadowColor: "#00B4FF", shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.2, shadowRadius: 30, elevation: 10 },
  modalIconBox: { width: 64, height: 64, borderRadius: 32, alignItems: "center", justifyContent: "center", marginBottom: 16, borderWidth: 1, borderColor: "#00B4FF44" },
  modalTitle: { fontSize: 18, fontWeight: "800", marginBottom: 12 },
  modalText: { fontSize: 14, textAlign: "center", lineHeight: 22, marginBottom: 12 },
  modalInput: { width: "100%", borderRadius: 12, fontSize: 24, fontWeight: "700", textAlign: "center", paddingVertical: 16, marginBottom: 24, borderWidth: 1 },
  modalBtnRow: { flexDirection: "row", gap: 12, width: "100%", marginTop: 10 },
  modalBtnCancel: { flex: 1, paddingVertical: 14, borderRadius: 12, alignItems: "center", borderWidth: 1 },
  modalBtnCancelText: { fontWeight: "700", fontSize: 14 },
  modalBtnConfirm: { flex: 1, paddingVertical: 14, borderRadius: 12, alignItems: "center", backgroundColor: "#00B4FF" },
  modalBtnConfirmText: { fontWeight: "800", fontSize: 14 },
  modalBottomSheet: { width: "100%", borderTopLeftRadius: 32, borderTopRightRadius: 32, padding: 24, paddingBottom: 40, borderWidth: 1, borderBottomWidth: 0, position: 'absolute', bottom: 0 },
  bottomSheetHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 24 },
  bottomSheetTitle: { fontSize: 18, fontWeight: "700" },
  techDataRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: '#1E2235' },
  techDataLabel: { fontSize: 14, fontWeight: "500" },
  techDataValue: { fontSize: 16, fontWeight: "600", fontVariant: ["tabular-nums"] },
  content: { paddingBottom: 28 },
  hero: { marginHorizontal: 20, marginBottom: 18 },
  heroTitle: { fontSize: 25, lineHeight: 31, fontWeight: '800', letterSpacing: -0.7 },
  heroSubtitle: { fontSize: 13, lineHeight: 19, marginTop: 3 },
  vehicleCard: { minHeight: 92, marginHorizontal: 20, marginBottom: 12, padding: 14, borderRadius: 17, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  vehicleIcon: { width: 44, height: 44, borderRadius: 13, backgroundColor: '#082A3A', alignItems: 'center', justifyContent: 'center' },
  vehicleInfo: { flex: 1, minWidth: 0 },
  eyebrow: { color: '#83A9C5', fontSize: 9, fontWeight: '700', letterSpacing: 0.8, marginBottom: 5 },
  vehicleTitle: { fontSize: 14, fontWeight: '700', marginBottom: 4 },
  vehicleSubtitle: { fontSize: 11, lineHeight: 16 },
  connectionCard: { marginHorizontal: 20, marginBottom: 20, padding: 15, borderRadius: 18, borderWidth: 1 },
  connectionHeading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  connectionStatus: { fontSize: 14, fontWeight: '700', flex: 1 },
  connectionLive: { color: '#00E6A2', fontSize: 9, fontWeight: '800', letterSpacing: 0.8 },
  connectionDescription: { fontSize: 11, lineHeight: 17, marginTop: 10, marginBottom: 12 },
  primaryAction: { minHeight: 44, borderRadius: 13, backgroundColor: '#00AEEF', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 12 },
  primaryActionText: { color: '#04131A', fontSize: 13, fontWeight: '800' },
  sectionHeading: { marginHorizontal: 20, marginBottom: 10, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  sectionTitle: { fontSize: 15, fontWeight: '700' },
  sectionHint: { fontSize: 10 },
  metricGrid: { marginHorizontal: 20, marginBottom: 15, flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  metricCard: { width: '48%', flexGrow: 1, minHeight: 82, paddingHorizontal: 13, paddingVertical: 12, borderRadius: 15, borderWidth: 1, justifyContent: 'space-between' },
  metricTopRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  metricLabel: { fontSize: 11, fontWeight: '500' },
  metricValueRow: { flexDirection: 'row', alignItems: 'baseline', gap: 5, marginTop: 9 },
  metricValue: { fontSize: 19, fontWeight: '700', fontVariant: ['tabular-nums'] },
  metricUnit: { fontSize: 11 },
  mileageCard: { marginHorizontal: 20, marginBottom: 22, padding: 13, borderRadius: 15, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 11 },
  mileageIcon: { width: 40, height: 40, borderRadius: 12, backgroundColor: '#082A3A', alignItems: 'center', justifyContent: 'center' },
  mileageInfo: { flex: 1 },
  mileageTitle: { fontSize: 13, fontWeight: '700' },
  mileageNumbers: { flexDirection: 'row', alignItems: 'baseline', gap: 14, marginTop: 4 },
  mileageValue: { fontSize: 16, fontWeight: '800', fontVariant: ['tabular-nums'] },
  mileageUnit: { color: '#00B4FF', fontSize: 10, fontWeight: '600' },
  mileageToday: { fontSize: 10 },
  mileageHint: { fontSize: 10, marginTop: 3 },
  quickCard: { marginHorizontal: 20, marginBottom: 8, minHeight: 64, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 15, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 11 },
  quickIcon: { width: 38, height: 38, borderRadius: 12, backgroundColor: '#082A3A', alignItems: 'center', justifyContent: 'center' },
  quickInfo: { flex: 1 },
  quickTitle: { fontSize: 12, fontWeight: '700', marginBottom: 3 },
  quickSubtitle: { fontSize: 10, lineHeight: 15 },
  chartSection: { marginHorizontal: 20, marginTop: 14 }
});
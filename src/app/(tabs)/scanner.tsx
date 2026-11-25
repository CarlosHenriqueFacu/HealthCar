import { ScreenContainer } from "@/components/screen-container";
import { MaterialIcons } from "@expo/vector-icons";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  NativeModules,
  PermissionsAndroid,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import RNBluetoothClassic from "react-native-bluetooth-classic";
import Animated, { FadeIn, FadeInUp, FadeOutUp } from "react-native-reanimated";

import { HealthCarHeader } from '@/components/HealthCarHeader';
import { useApp } from '@/contexts/AppContext';
import { useAuth } from '@/contexts/AuthContext';

import { iniciarSessaoLocal, obterResumoSessoes, obterVeiculoLocal, salvarFalhaDTCLocal } from '@/database/database';
import { parseDtcResponse, resolveDtcMetadata } from '@/utils/dtcParser';
import { sendObdCommand } from '@/utils/obdTelemetryMetrics';

const { OBDBluetooth } = NativeModules;

const SEVERITY_CONFIG = {
  critical: { color: "#FF3D57", bg: "#FF3D5722", labelKey: "critico", icon: "error" as const },
  warning: { color: "#FFB300", bg: "#FFB30022", labelKey: "aviso", icon: "warning" as const },
  resolved: { color: "#00E676", bg: "#00E67622", labelKey: "resolvido", icon: "check-circle" as const },
};

const comTimeout = (promessa: Promise<any>, tempoMs: number, mensagemErro: string) => {
  return Promise.race([
    promessa,
    new Promise((_, reject) => setTimeout(() => reject(new Error(mensagemErro)), tempoMs))
  ]);
};

type ScannerReadStatus = 'idle' | 'ok' | 'no_data' | 'timeout' | 'error';

export default function ScannerScreen() {
  const { theme, language, t } = useApp();
  const { user } = useAuth();

  const isDark = theme === 'dark';
  const bgColor = isDark ? '#0A0A0F' : '#F1F5F9';
  const cardColor = isDark ? '#12141A' : '#FFFFFF';
  const textColor = isDark ? '#F0F2FF' : '#0F172A';
  const subTextColor = isDark ? '#8892A4' : '#64748B';
  const borderColor = isDark ? '#1E2235' : '#E2E8F0';

  const [scanning, setScanning] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [scanStage, setScanStage] = useState("");
  const [scanStatus, setScanStatus] = useState<ScannerReadStatus>('idle');
  const [faults, setFaults] = useState<any[]>([]);
  const [showDbAlert, setShowDbAlert] = useState(false);
  const activeSessionRef = useRef<string>('sem_sessao');

  // Fórmula com piso garantido em 0 (para 8+ falhas) e exibida apenas quando scanStatus === 'ok'
  const healthScore = Math.max(0, 100 - (faults.length * 13));
  const isHealthy = scanStatus === 'ok' && faults.length === 0 && !scanning;
  const showScoreCard = scanStatus === 'ok' && !scanning;

  async function garantirPermissoesBluetooth() {
    if (Platform.OS !== "android" || Platform.Version < 31) return;
    const permissoes = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
    ]);
    const autorizadas = Object.values(permissoes).every(
      permissao => permissao === PermissionsAndroid.RESULTS.GRANTED
    );
    if (!autorizadas) {
      throw new Error("ERR_BT_PERMISSION");
    }
  }

  useEffect(() => {
    handleScan();
  }, []);

  async function resolveCurrentSessionId(): Promise<string> {
    try {
      if (!user?.uid) return 'sem_sessao';
      const vehicle = await obterVeiculoLocal(user.uid);
      if (!vehicle) return 'sem_sessao';
      const sessions = await obterResumoSessoes(user.uid, vehicle.id);
      const sid = sessions[0]?.id ?? await iniciarSessaoLocal(user.uid, vehicle.id, 'ISO_15765-4');
      activeSessionRef.current = sid;
      return sid;
    } catch {
      return activeSessionRef.current || 'sem_sessao';
    }
  }

  async function connectToScanner(sessionId: string) {
    await garantirPermissoesBluetooth();
    const devices = await RNBluetoothClassic.getBondedDevices();
    const obdDevice = devices.find((d: any) =>
      d.name && (
        d.name.toUpperCase().includes("OBD") ||
        d.name.toUpperCase().includes("ELM") ||
        d.name.toUpperCase().includes("V-LINK")
      )
    );

    if (!obdDevice) throw new Error("ERR_NO_PAIRED_SCANNER");

    setScanStage(t('stageConectandoBt'));
    await comTimeout(OBDBluetooth.connect(obdDevice.address), 12000, "TIMEOUT_CONEXAO");

    setScanStage(t('stageConfigurandoProto'));
    await sendObdCommand({ command: "ATZ", sessionId, isReconnect: true, source: "scanner_init", timeoutMs: 3000 });
    await new Promise(resolve => setTimeout(resolve, 1000));
    await sendObdCommand({ command: "ATE0", sessionId, isReconnect: true, source: "scanner_init", timeoutMs: 2500 });
    await sendObdCommand({ command: "ATSP0", sessionId, isReconnect: true, source: "scanner_init", timeoutMs: 2500 });
    await sendObdCommand({ command: "0100", sessionId, isReconnect: true, source: "scanner_init", timeoutMs: 3000 });
    await new Promise(resolve => setTimeout(resolve, 1000));
    setIsConnected(true);
  }

  async function handleScan() {
    setScanning(true);
    setScanStage(t('stageNegociandoObd'));
    setScanStatus('idle');
    setFaults([]);
    setShowDbAlert(false);
    let backgroundPollingPaused = false;

    try {
      await garantirPermissoesBluetooth();
      const sessionId = await resolveCurrentSessionId();

      await OBDBluetooth.pauseBackgroundPolling(true);
      backgroundPollingPaused = true;
      await new Promise(resolve => setTimeout(resolve, 800));
      setScanStage(t('stageConsultandoEcu'));

      let respRaw: string;
      try {
        const res = await sendObdCommand({
          command: "03",
          sessionId,
          isReconnect: false,
          source: "scanner",
          timeoutMs: 6000,
        });
        if (res.status === 'timeout') throw new Error("TIMEOUT_SCAN");
        respRaw = res.raw;
      } catch {
        await connectToScanner(sessionId);
        const res = await sendObdCommand({
          command: "03",
          sessionId,
          isReconnect: true,
          source: "scanner",
          timeoutMs: 8000,
        });
        if (res.status === 'timeout') throw new Error("TIMEOUT_SCAN");
        respRaw = res.raw;
      }

      if (!respRaw || respRaw.includes("TIMEOUT") || respRaw.includes("INCOMPLETO")) {
        setScanStatus('timeout');
        throw new Error("TIMEOUT_ECU");
      }
      setIsConnected(true);

      await new Promise(resolve => setTimeout(resolve, 800));
      setScanStage(t('stageDecodificando'));

      await new Promise(resolve => setTimeout(resolve, 800));

      const parsed = parseDtcResponse(respRaw);
      if (parsed.status === "TIMEOUT") {
        setScanStatus('timeout');
        throw new Error("TIMEOUT_ECU");
      }
      if (parsed.status === "NO_DATA") {
        setScanStatus('no_data');
        setFaults([]);
        return;
      }
      if (parsed.status === "ERROR") {
        setScanStatus('error');
        throw new Error("ERR_ECU_PARSE");
      }

      const newFaults = parsed.codes.map((code) => {
        const meta = resolveDtcMetadata(code, language);
        return {
          code: meta.code,
          desc: meta.desc,
          system: meta.system,
          severity: meta.severity,
          scope: meta.scope,
        };
      });

      setScanStatus('ok');
      setFaults(newFaults);

      if (newFaults.length > 0) {
        if (!user?.uid) throw new Error('ERR_NOT_AUTHENTICATED');
        const vehicle = await obterVeiculoLocal(user.uid);
        if (!vehicle) throw new Error('ERR_NO_VEHICLE');
        const sessions = await obterResumoSessoes(user.uid, vehicle.id);
        const dbSessionId = sessions[0]?.id ?? await iniciarSessaoLocal(user.uid, vehicle.id, 'ISO_15765-4');
        for (const fault of newFaults) {
          await salvarFalhaDTCLocal(
            user.uid,
            dbSessionId,
            fault.code,
            fault.desc,
            fault.system,
            fault.severity
          );
        }

        setShowDbAlert(true);
        setTimeout(() => setShowDbAlert(false), 4000);
      }

    } catch (error) {
      setIsConnected(false);
      let mensagem = t('erroMatrizEcu');

      if (error instanceof Error) {
        if (error.message === "ERR_BT_PERMISSION") {
          setScanStatus('error');
          mensagem = t('erroPermissaoBtScanner');
        } else if (error.message === "ERR_NO_PAIRED_SCANNER") {
          setScanStatus('error');
          mensagem = t('nenhumScannerPareado');
        } else if (error.message === "ERR_NOT_AUTHENTICATED") {
          setScanStatus('error');
          mensagem = t('erroContaDiagnostico');
        } else if (error.message === "ERR_NO_VEHICLE") {
          setScanStatus('error');
          mensagem = t('erroVeiculoDiagnostico');
        } else if (error.message.includes("TIMEOUT")) {
          setScanStatus('timeout');
          mensagem = t('erroTimeoutScanner');
        } else {
          setScanStatus('error');
        }
      } else {
        setScanStatus('error');
      }

      Alert.alert(t('avisoConexao'), mensagem);
      console.log("[Scanner Error]", error);
    } finally {
      if (backgroundPollingPaused) {
        await OBDBluetooth.pauseBackgroundPolling(false).catch(() => {});
      }
      setScanning(false);
      setScanStage("");
    }
  }

  function handleSchedule() {
    Alert.alert(
      t('agendarRevisao'),
      t('agendarRevisaoDesc'),
      [
        { text: t('cancelar'), style: "cancel" },
        { text: t('agendar'), onPress: () => Alert.alert(t('sucesso'), t('solicitacaoEnviada')) },
      ]
    );
  }

  return (
    <ScreenContainer containerClassName="" style={{ backgroundColor: bgColor }} edges={["top", "left", "right"]}>
      {showDbAlert && (
        <Animated.View entering={FadeInUp.duration(400)} exiting={FadeOutUp.duration(400)} style={styles.toastContainer}>
          <MaterialIcons name="save-alt" size={18} color="#20D9A0" />
          <Text style={styles.toastText}>{t('relatorioDtcGravado')}</Text>
        </Animated.View>
      )}

      <ScrollView style={styles.screenScroll} contentContainerStyle={styles.screenContent} showsVerticalScrollIndicator={false}>
        <HealthCarHeader />

        <View style={styles.pageHeading}>
          <Text style={[styles.pageTitle, { color: textColor }]}>{t('tituloScanner')}</Text>
          <Text style={[styles.pageSubtitle, { color: subTextColor }]}>{t('scannerSubtitulo')}</Text>
        </View>

        <View style={[styles.connectionCard, { backgroundColor: cardColor, borderColor }]}>
          <View style={[styles.connectionIcon, { backgroundColor: isConnected ? '#0B342B' : '#1A202A' }]}>
            <MaterialIcons name={isConnected ? 'bluetooth-connected' : 'bluetooth-disabled'} size={20} color={isConnected ? '#20D9A0' : '#9AA5B5'} />
          </View>
          <View style={styles.connectionInfo}>
            <Text style={[styles.connectionTitle, { color: textColor }]}>{isConnected ? t('scannerConectado') : t('scannerDesconectado')}</Text>
            <Text style={[styles.connectionSubtitle, { color: subTextColor }]}>
              {isConnected ? t('adaptadorPronto') : t('conecteAdaptadorPareado')}
            </Text>
          </View>
          <Text style={[styles.connectionBadge, { color: isConnected ? '#20D9A0' : subTextColor }]}>{isConnected ? t('online') : t('offline')}</Text>
        </View>

        <View style={[styles.diagnosticCard, { backgroundColor: cardColor, borderColor }]}>
          <View style={styles.diagnosticIcon}><MaterialIcons name="center-focus-weak" size={24} color="#00B4FF" /></View>
          <Text style={[styles.diagnosticTitle, { color: textColor }]}>
            {scanning ? t('analisandoEcu') : scanStatus === 'ok' ? t('diagnosticoConcluido') : t('prontoParaVerificar')}
          </Text>
          <Text style={[styles.diagnosticDescription, { color: subTextColor }]}>
            {scanning ? scanStage : t('scannerInstrucao')}
          </Text>
          <Pressable
            onPress={handleScan}
            disabled={scanning}
            style={({ pressed }) => [styles.diagnosticButton, pressed && { opacity: 0.82 }, scanning && { opacity: 0.65 }]}
          >
            <MaterialIcons name={isConnected ? 'refresh' : 'bluetooth-searching'} size={18} color="#04131A" />
            <Text style={styles.diagnosticButtonText}>
              {scanning ? t('escaneandoEcu') : isConnected ? t('novoEscaneamento') : t('conectarIniciarDiag')}
            </Text>
          </Pressable>
          <View style={[styles.infoBox, { backgroundColor: isDark ? '#191D26' : '#F1F5F9' }]}>
            <MaterialIcons name="info-outline" size={17} color={subTextColor} />
            <Text style={[styles.infoText, { color: subTextColor }]}>{t('scannerInfoBox')}</Text>
          </View>
        </View>

        {/* Escore (H06): exibido apenas em leitura válida (OK), nunca em erro, timeout ou NO DATA */}
        {showScoreCard && (
          <View style={[styles.scoreWrapper, { backgroundColor: cardColor, borderColor }]}>
            <View style={styles.scoreRow}>
              <View style={styles.scoreCopy}>
                <Text style={[styles.scoreLabel, { color: subTextColor }]}>{t('saudeVeiculo')}</Text>
                <Text style={[styles.scoreValue, { color: isHealthy ? '#20D9A0' : '#FFB547' }]}>
                  {healthScore}
                  <Text style={[styles.scoreTotal, { color: subTextColor }]}> / 100</Text>
                </Text>
                <Text style={[styles.scoreCaption, { color: subTextColor }]}>
                  {isHealthy ? t('emPerfeitoEstado') : `${faults.length} ${t('errosEncontrados')}`}
                </Text>
              </View>
              <View style={[styles.scoreTrack, { backgroundColor: borderColor }]}>
                <View style={[styles.scoreFill, { width: `${healthScore}%` as any, backgroundColor: isHealthy ? '#20D9A0' : '#FFB547' }]} />
              </View>
            </View>
            <View style={[styles.disclaimerBox, { backgroundColor: isDark ? '#191D26' : '#F1F5F9' }]}>
              <MaterialIcons name="info-outline" size={15} color={subTextColor} />
              <Text style={[styles.disclaimerText, { color: subTextColor }]}>
                {t('escoreAvisoInformativo')}
              </Text>
            </View>
          </View>
        )}

        <View style={styles.resultHeading}>
          <Text style={[styles.resultSectionTitle, { color: textColor }]}>{t('resultadoDiagnostico')}</Text>
          <Text style={[styles.resultCaption, { color: subTextColor }]}>
            {faults.length > 0
              ? `${faults.length} ${t('errosEncontrados')}`
              : scanStatus === 'ok'
                ? t('leituraConcluida')
                : scanStatus === 'no_data'
                  ? 'NO DATA'
                  : t('nenhumaLeituraRealizada')}
          </Text>
        </View>

        {!scanning && faults.length === 0 && (
          <View style={[styles.emptyResult, { backgroundColor: cardColor, borderColor }]}>
            <View style={styles.resultIcon}>
              <MaterialIcons
                name={scanStatus === 'no_data' ? 'warning-amber' : 'assignment'}
                size={20}
                color={scanStatus === 'no_data' ? '#FFB300' : '#00B4FF'}
              />
            </View>
            <View style={styles.emptyCopy}>
              <Text style={[styles.emptyTitle, { color: textColor }]}>
                {scanStatus === 'no_data'
                  ? t('leituraSemDadosTitulo')
                  : scanStatus === 'ok'
                    ? t('emPerfeitoEstado')
                    : t('codigosApareceraoAqui')}
              </Text>
              <Text style={[styles.emptyDesc, { color: subTextColor }]}>
                {scanStatus === 'no_data'
                  ? t('leituraSemDadosDesc')
                  : scanStatus === 'ok'
                    ? t('escoreAvisoInformativo')
                    : t('codigosApareceraoDesc')}
              </Text>
            </View>
          </View>
        )}

        {faults.map((fault, index) => {
          const cfg = SEVERITY_CONFIG[fault.severity as keyof typeof SEVERITY_CONFIG] || SEVERITY_CONFIG.warning;
          const meta = resolveDtcMetadata(fault.code, language);
          const isManufacturer = meta.scope === 'manufacturer';

          return (
            <View key={`${fault.code}-${index}`} style={[styles.faultCard, { backgroundColor: cardColor, borderColor }, { marginHorizontal: 20, marginBottom: 9 }]}>
              <View style={[styles.faultIconWrap, { backgroundColor: cfg.bg }]}>
                <MaterialIcons name={cfg.icon} size={21} color={cfg.color} />
              </View>
              <View style={styles.faultInfo}>
                <View style={styles.faultHeader}>
                  <Text style={[styles.faultCode, { color: textColor }]}>{meta.code}</Text>
                  <View style={[styles.faultBadge, { backgroundColor: cfg.bg }]}>
                    <Text style={[styles.faultBadgeText, { color: cfg.color }]}>{t(cfg.labelKey)}</Text>
                  </View>
                  {isManufacturer && (
                    <View style={[styles.faultBadge, { backgroundColor: '#FFB30022' }]}>
                      <Text style={[styles.faultBadgeText, { color: '#FFB300' }]}>{t('badgeFabricante')}</Text>
                    </View>
                  )}
                </View>
                <Text style={[styles.faultDesc, { color: subTextColor }]}>{meta.desc}</Text>
                <Text style={[styles.faultSystem, { color: subTextColor }]}>{meta.system}</Text>

                {isManufacturer && (
                  <View style={styles.manufacturerNotice}>
                    <MaterialIcons name="info-outline" size={14} color="#FFB300" />
                    <Text style={styles.manufacturerNoticeText}>{t('avisoFaixaFabricante')}</Text>
                  </View>
                )}
              </View>
            </View>
          );
        })}

        {faults.length > 0 && (
          <Pressable onPress={handleSchedule} style={({ pressed }) => [styles.scheduleBtn, { marginHorizontal: 20 }, pressed && { opacity: 0.8 }]}>
            <MaterialIcons name="event" size={19} color="#04131A" />
            <Text style={styles.scheduleBtnText}>{t('agendarRevisao')}</Text>
          </Pressable>
        )}
      </ScrollView>

      <Modal visible={scanning} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <Animated.View entering={FadeIn.duration(300)} style={[styles.loadingBox, { backgroundColor: cardColor, borderColor }]}>
            <ActivityIndicator size="large" color="#00B4FF" style={{ marginBottom: 16 }} />
            <Text style={[styles.loadingTitle, { color: textColor }]}>{t('diagnosticandoVeiculo')}</Text>
            <Text style={[styles.loadingStage, { color: subTextColor }]}>{scanStage}</Text>
          </Animated.View>
        </View>
      </Modal>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  toastContainer: { position: 'absolute', top: 70, left: 20, right: 20, backgroundColor: '#1E2235', flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#00E67644', zIndex: 100, shadowColor: "#00E676", shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.2, shadowRadius: 10, elevation: 6 },
  toastText: { color: '#00E676', fontSize: 12, fontWeight: '700' },
  modalOverlay: { flex: 1, backgroundColor: "rgba(10, 10, 15, 0.8)", justifyContent: "center", alignItems: "center", padding: 20 },
  loadingBox: { width: "85%", borderRadius: 24, padding: 30, borderWidth: 1, alignItems: "center", shadowColor: "#00B4FF", shadowOffset: { width: 0, height: 0 }, shadowOpacity: 0.2, shadowRadius: 30, elevation: 10 },
  loadingTitle: { fontSize: 18, fontWeight: "800", marginBottom: 8 },
  loadingStage: { fontSize: 13, textAlign: "center", fontStyle: "italic" },
  emptyTitle: { fontSize: 14, fontWeight: "700" },
  emptyDesc: { fontSize: 11, lineHeight: 16, marginTop: 3 },
  faultCard: { borderRadius: 14, padding: 14, borderWidth: 1, flexDirection: "row", gap: 12, alignItems: "flex-start" },
  faultIconWrap: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  faultInfo: { flex: 1 },
  faultHeader: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, marginBottom: 4 },
  faultCode: { fontSize: 16, fontWeight: "800", fontVariant: ["tabular-nums"], fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  faultBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 },
  faultBadgeText: { fontSize: 10, fontWeight: "700" },
  faultDesc: { fontSize: 12, lineHeight: 18, marginBottom: 2 },
  faultSystem: { fontSize: 10, textTransform: "uppercase", letterSpacing: 0.5 },
  manufacturerNotice: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: 8, padding: 8, borderRadius: 8, backgroundColor: "#FFB30016", borderWidth: 1, borderColor: "#FFB30044" },
  manufacturerNoticeText: { flex: 1, color: "#FFB300", fontSize: 10, lineHeight: 14, fontWeight: "600" },
  scheduleBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: "#00B4FF", borderRadius: 14, paddingVertical: 14, marginTop: 8 },
  scheduleBtnText: { fontSize: 15, fontWeight: "700", color: "#04131A" },
  screenScroll: { flex: 1 },
  screenContent: { paddingBottom: 26 },
  pageHeading: { marginHorizontal: 20, marginTop: -5, marginBottom: 16 },
  pageTitle: { fontSize: 25, lineHeight: 31, fontWeight: '800', letterSpacing: -0.7 },
  pageSubtitle: { fontSize: 13, lineHeight: 19, marginTop: 3 },
  connectionCard: { marginHorizontal: 20, marginBottom: 14, minHeight: 68, paddingHorizontal: 12, paddingVertical: 11, borderRadius: 15, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  connectionIcon: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  connectionInfo: { flex: 1 },
  connectionTitle: { fontSize: 12, fontWeight: '700', marginBottom: 3 },
  connectionSubtitle: { fontSize: 10, lineHeight: 14 },
  connectionBadge: { fontSize: 10, fontWeight: '700' },
  diagnosticCard: { marginHorizontal: 20, marginBottom: 20, padding: 17, borderRadius: 19, borderWidth: 1, alignItems: 'center' },
  diagnosticIcon: { width: 54, height: 54, borderRadius: 17, backgroundColor: '#082A3A', alignItems: 'center', justifyContent: 'center', marginTop: 2, marginBottom: 14 },
  diagnosticTitle: { fontSize: 16, fontWeight: '800', textAlign: 'center' },
  diagnosticDescription: { fontSize: 11, lineHeight: 17, textAlign: 'center', marginTop: 7, marginBottom: 14, paddingHorizontal: 5 },
  diagnosticButton: { width: '100%', minHeight: 46, borderRadius: 13, backgroundColor: '#00AEEF', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 10 },
  diagnosticButtonText: { color: '#04131A', fontSize: 12, fontWeight: '800', textAlign: 'center' },
  infoBox: { width: '100%', minHeight: 43, marginTop: 12, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  infoText: { flex: 1, fontSize: 9, lineHeight: 14 },
  scoreWrapper: { marginHorizontal: 20, marginBottom: 19, padding: 13, borderRadius: 15, borderWidth: 1, gap: 10 },
  scoreRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  scoreCopy: { flex: 1 },
  scoreLabel: { fontSize: 10, marginBottom: 3 },
  scoreValue: { fontSize: 20, fontWeight: '800', fontVariant: ['tabular-nums'] },
  scoreTotal: { fontSize: 11, fontWeight: '500' },
  scoreCaption: { fontSize: 10, marginTop: 3 },
  scoreTrack: { width: 72, height: 5, borderRadius: 3, overflow: 'hidden' },
  scoreFill: { height: '100%', borderRadius: 3 },
  disclaimerBox: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, flexDirection: 'row', alignItems: 'flex-start', gap: 7 },
  disclaimerText: { flex: 1, fontSize: 9, lineHeight: 14 },
  resultHeading: { marginHorizontal: 20, marginBottom: 10, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  resultCaption: { fontSize: 9 },
  resultSectionTitle: { fontSize: 14, fontWeight: '700' },
  emptyResult: { marginHorizontal: 20, marginBottom: 10, minHeight: 64, padding: 12, borderRadius: 15, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  resultIcon: { width: 37, height: 37, borderRadius: 11, backgroundColor: '#082A3A', alignItems: 'center', justifyContent: 'center' },
  emptyCopy: { flex: 1 },
});
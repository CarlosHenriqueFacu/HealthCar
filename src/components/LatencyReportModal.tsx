import { MaterialCommunityIcons, MaterialIcons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
    Alert,
    Modal,
    Platform,
    Pressable,
    ScrollView,
    Share,
    StyleSheet,
    Text,
    View,
} from 'react-native';

import { useApp } from '@/contexts/AppContext';
import {
    buildLatencyCsv,
    buildLatencySummaryTxt,
    clearObdLatencyLogs,
    computeLatencySummary,
    getDeviceEnvironmentInfo,
    getObdLatencyLogs,
    ObdLatencyRecord,
} from '@/utils/obdTelemetryMetrics';

interface LatencyReportModalProps {
  visible: boolean;
  onClose: () => void;
}

function fmtMs(value: number | null): string {
  return value === null ? '--' : `${value.toFixed(1)}`;
}

export function LatencyReportModal({ visible, onClose }: LatencyReportModalProps) {
  const { theme, language } = useApp();
  const isDark = theme === 'dark';

  const bgColor = isDark ? '#0A0A0F' : '#F1F5F9';
  const cardColor = isDark ? '#12141A' : '#FFFFFF';
  const textColor = isDark ? '#F0F2FF' : '#0F172A';
  const subTextColor = isDark ? '#8892A4' : '#64748B';
  const borderColor = isDark ? '#1E2235' : '#E2E8F0';
  const rowAltColor = isDark ? '#161A24' : '#F8FAFC';

  const [records, setRecords] = useState<ObdLatencyRecord[]>([]);
  const [generatedAt, setGeneratedAt] = useState('');
  const [previewFormat, setPreviewFormat] = useState<'none' | 'txt' | 'csv'>('none');

  const env = useMemo(() => getDeviceEnvironmentInfo(), []);
  const appVersion = Constants.expoConfig?.version ?? '1.0.0';
  const androidBuild = (Constants.expoConfig?.android as { versionCode?: number } | undefined)?.versionCode ?? 1;
  const appBuildLabel = `HealthCar v${appVersion} (Build ${androidBuild}) · ${env.androidVersion}`;

  const loadLogs = useCallback(async () => {
    const data = await getObdLatencyLogs();
    setRecords(data);
    setGeneratedAt(new Date().toLocaleString(language === 'en' ? 'en-US' : 'pt-BR'));
  }, [language]);

  useEffect(() => {
    if (visible) {
      void loadLogs();
      setPreviewFormat('none');
    }
  }, [visible, loadLogs]);

  const summary = useMemo(() => computeLatencySummary(records), [records]);
  const txtReport = useMemo(
    () => buildLatencySummaryTxt(records, appBuildLabel, generatedAt),
    [records, appBuildLabel, generatedAt],
  );
  const csvReport = useMemo(
    () => buildLatencyCsv(records, appBuildLabel),
    [records, appBuildLabel],
  );

  const handleShare = async (format: 'txt' | 'csv') => {
    try {
      await Share.share({
        title: format === 'csv' ? 'HealthCar_Latencia_PIDs_H03.csv' : 'HealthCar_Resumo_Latencia_H03.txt',
        message: format === 'csv' ? csvReport : txtReport,
      });
    } catch {
      Alert.alert('Aviso', 'Não foi possível abrir o compartilhamento. Use "Ver Texto Copiável".');
    }
  };

  const handleClear = () => {
    Alert.alert(
      'Limpar registros H03?',
      'Isso apaga as amostras de latência coletadas até agora para iniciar uma nova bateria no veículo.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Limpar',
          style: 'destructive',
          onPress: async () => {
            await clearObdLatencyLogs();
            await loadLogs();
          },
        },
      ],
    );
  };

  const g = summary.overall;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { backgroundColor: bgColor }]}>
        <View style={[styles.header, { backgroundColor: cardColor, borderBottomColor: borderColor }]}>
          <View style={styles.headerLeft}>
            <MaterialCommunityIcons name="timer-outline" size={22} color="#00B4FF" />
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: textColor }]} numberOfLines={1}>
                Relatório de Latência e PIDs (H03)
              </Text>
              <Text style={[styles.subtitle, { color: subTextColor }]} numberOfLines={1}>
                {appBuildLabel}
              </Text>
            </View>
          </View>
          <Pressable onPress={onClose} style={({ pressed }) => [styles.closeBtn, { borderColor }, pressed && { opacity: 0.7 }]}>
            <MaterialIcons name="close" size={20} color={textColor} />
          </Pressable>
        </View>

        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          {/* Card Resumo Geral */}
          <View style={[styles.summaryCard, { backgroundColor: cardColor, borderColor }]}>
            <Text style={[styles.summaryLabel, { color: subTextColor }]}>
              LATÊNCIA COMANDO-TELA (MONOTÔNICO · ISOLADA DOS CICLOS DE 1,2 s E 5 s)
            </Text>
            <Text style={[styles.deviceInfo, { color: textColor }]}>
              {env.deviceModel} · {env.androidVersion}
            </Text>
            <Text style={[styles.summaryMeta, { color: subTextColor }]}>
              Atualizado em {generatedAt} · Normal: {summary.normalSamples} · Reconexão/Init: {summary.reconnectSamples}
            </Text>

            <View style={styles.kpiGrid}>
              <View style={[styles.kpiBox, { borderColor }]}>
                <Text style={[styles.kpiLabel, { color: subTextColor }]}>Amostras (N)</Text>
                <Text style={[styles.kpiValue, { color: '#00B4FF' }]}>{g.total}</Text>
              </View>
              <View style={[styles.kpiBox, { borderColor }]}>
                <Text style={[styles.kpiLabel, { color: subTextColor }]}>Taxa Falha</Text>
                <Text style={[styles.kpiValue, { color: g.failureRatePct > 10 ? '#FF3D57' : '#00E676' }]}>
                  {g.failureRatePct.toFixed(1)}%
                </Text>
              </View>
              <View style={[styles.kpiBox, { borderColor }]}>
                <Text style={[styles.kpiLabel, { color: subTextColor }]}>Mediana (ms)</Text>
                <Text style={[styles.kpiValue, { color: textColor }]}>{fmtMs(g.medianMs)}</Text>
              </View>
              <View style={[styles.kpiBox, { borderColor }]}>
                <Text style={[styles.kpiLabel, { color: subTextColor }]}>p95 (ms)</Text>
                <Text style={[styles.kpiValue, { color: textColor }]}>{fmtMs(g.p95Ms)}</Text>
              </View>
            </View>

            <Text style={[styles.subBreakdown, { color: subTextColor }]}>
              Mín: {fmtMs(g.minMs)} ms · Máx: {fmtMs(g.maxMs)} ms · OK: {g.okCount} · NO_DATA: {g.noDataCount} · TIMEOUT: {g.timeoutCount} · ERROR: {g.errorCount}
            </Text>
          </View>

          {/* Tabela por PID */}
          <View style={[styles.tableCard, { backgroundColor: cardColor, borderColor }]}>
            <Text style={[styles.tableHint, { color: subTextColor }]}>
              Métricas por PID (valores em ms sobre amostras OK; arraste para o lado)
            </Text>

            {summary.byPid.length === 0 ? (
              <View style={styles.emptyBox}>
                <MaterialCommunityIcons name="car-connected" size={28} color={subTextColor} />
                <Text style={[styles.emptyTitle, { color: textColor }]}>Nenhuma amostra coletada</Text>
                <Text style={[styles.emptyDesc, { color: subTextColor }]}>
                  Conecte ao adaptador OBD-II (Início, Painel Tempo Real ou Scanner) para registrar a latência real de cada PID.
                </Text>
              </View>
            ) : (
              <ScrollView horizontal showsHorizontalScrollIndicator={true}>
                <View>
                  <View style={[styles.tableRow, styles.tableHeader, { borderBottomColor: borderColor }]}>
                    <Text style={[styles.th, styles.colPid]}>PID</Text>
                    <Text style={[styles.th, styles.colNum]}>N</Text>
                    <Text style={[styles.th, styles.colMs]}>Mín (ms)</Text>
                    <Text style={[styles.th, styles.colMs]}>Mediana</Text>
                    <Text style={[styles.th, styles.colMs]}>p95</Text>
                    <Text style={[styles.th, styles.colMs]}>Máx (ms)</Text>
                    <Text style={[styles.th, styles.colFail]}>Falha %</Text>
                  </View>

                  {/* Linha Geral */}
                  <View style={[styles.tableRow, { backgroundColor: isDark ? '#0E2433' : '#E0F2FE', borderBottomColor: borderColor }]}>
                    <Text style={[styles.cellPid, styles.colPid, { color: '#00B4FF' }]}>GERAL</Text>
                    <Text style={[styles.cellMono, styles.colNum, { color: textColor }]}>{g.total}</Text>
                    <Text style={[styles.cellMono, styles.colMs, { color: textColor }]}>{fmtMs(g.minMs)}</Text>
                    <Text style={[styles.cellMono, styles.colMs, { color: textColor }]}>{fmtMs(g.medianMs)}</Text>
                    <Text style={[styles.cellMono, styles.colMs, { color: textColor }]}>{fmtMs(g.p95Ms)}</Text>
                    <Text style={[styles.cellMono, styles.colMs, { color: textColor }]}>{fmtMs(g.maxMs)}</Text>
                    <Text style={[styles.cellMono, styles.colFail, { color: g.failureRatePct > 10 ? '#FF3D57' : '#00E676' }]}>
                      {g.failureRatePct.toFixed(1)}%
                    </Text>
                  </View>

                  {summary.byPid.map((row, idx) => (
                    <View
                      key={row.pid}
                      style={[
                        styles.tableRow,
                        {
                          backgroundColor: idx % 2 === 1 ? rowAltColor : 'transparent',
                          borderBottomColor: borderColor,
                        },
                      ]}
                    >
                      <Text style={[styles.cellPid, styles.colPid, { color: textColor }]}>{row.pid}</Text>
                      <Text style={[styles.cellMono, styles.colNum, { color: textColor }]}>{row.total}</Text>
                      <Text style={[styles.cellMono, styles.colMs, { color: subTextColor }]}>{fmtMs(row.minMs)}</Text>
                      <Text style={[styles.cellMono, styles.colMs, { color: textColor }]}>{fmtMs(row.medianMs)}</Text>
                      <Text style={[styles.cellMono, styles.colMs, { color: textColor }]}>{fmtMs(row.p95Ms)}</Text>
                      <Text style={[styles.cellMono, styles.colMs, { color: subTextColor }]}>{fmtMs(row.maxMs)}</Text>
                      <Text style={[styles.cellMono, styles.colFail, { color: row.failureRatePct > 10 ? '#FF3D57' : '#00E676' }]}>
                        {row.failureRatePct.toFixed(1)}%
                      </Text>
                    </View>
                  ))}
                </View>
              </ScrollView>
            )}
          </View>

          {/* Ações */}
          <View style={styles.actionsRow}>
            <Pressable
              onPress={() => void handleShare('csv')}
              style={({ pressed }) => [styles.actionBtnPrimary, pressed && { opacity: 0.8 }]}
            >
              <MaterialIcons name="table-chart" size={18} color="#04131A" />
              <Text style={styles.actionBtnPrimaryText}>Compartilhar CSV</Text>
            </Pressable>

            <Pressable
              onPress={() => void handleShare('txt')}
              style={({ pressed }) => [styles.actionBtnSecondary, { borderColor: '#00B4FF' }, pressed && { opacity: 0.8 }]}
            >
              <MaterialIcons name="share" size={18} color="#00B4FF" />
              <Text style={[styles.actionBtnSecondaryText, { color: '#00B4FF' }]}>Compartilhar Resumo TXT</Text>
            </Pressable>
          </View>

          <View style={styles.actionsRow}>
            <Pressable
              onPress={() => setPreviewFormat((prev) => (prev === 'txt' ? 'csv' : prev === 'csv' ? 'none' : 'txt'))}
              style={({ pressed }) => [styles.actionBtnSecondary, { borderColor }, pressed && { opacity: 0.8 }]}
            >
              <MaterialIcons name="content-copy" size={16} color={textColor} />
              <Text style={[styles.actionBtnSecondaryText, { color: textColor }]}>
                {previewFormat === 'none'
                  ? 'Ver Texto Copiável (TXT/CSV)'
                  : previewFormat === 'txt'
                    ? 'Alternar para CSV'
                    : 'Ocultar Prévia'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => void loadLogs()}
              style={({ pressed }) => [styles.actionBtnSmall, { borderColor }, pressed && { opacity: 0.8 }]}
            >
              <MaterialIcons name="refresh" size={18} color={textColor} />
            </Pressable>

            <Pressable
              onPress={handleClear}
              style={({ pressed }) => [styles.actionBtnSmall, { borderColor: '#FF3D5744' }, pressed && { opacity: 0.8 }]}
            >
              <MaterialIcons name="delete-outline" size={18} color="#FF3D57" />
            </Pressable>
          </View>

          {previewFormat !== 'none' && (
            <View style={[styles.previewBox, { backgroundColor: cardColor, borderColor }]}>
              <Text style={[styles.previewTitle, { color: '#00B4FF' }]}>
                Prévia {previewFormat.toUpperCase()} (pressione e segure para copiar)
              </Text>
              <Text selectable style={[styles.previewText, { color: textColor }]}>
                {previewFormat === 'txt' ? txtReport : csvReport}
              </Text>
            </View>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingTop: Platform.OS === 'android' ? 12 : 44 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    gap: 10,
  },
  headerLeft: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { fontSize: 15, fontWeight: '800' },
  subtitle: { fontSize: 11, marginTop: 2 },
  closeBtn: { width: 36, height: 36, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  scroll: { flex: 1 },
  scrollContent: { padding: 16, paddingBottom: 40, gap: 14 },
  summaryCard: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 8 },
  summaryLabel: { fontSize: 9, fontWeight: '700', letterSpacing: 0.5 },
  deviceInfo: { fontSize: 13, fontWeight: '700' },
  summaryMeta: { fontSize: 11 },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  kpiBox: { width: '48%', flexGrow: 1, borderRadius: 12, borderWidth: 1, padding: 10 },
  kpiLabel: { fontSize: 10, marginBottom: 3 },
  kpiValue: { fontSize: 18, fontWeight: '800', fontVariant: ['tabular-nums'] },
  subBreakdown: { fontSize: 10, lineHeight: 15, marginTop: 2 },
  tableCard: { borderRadius: 16, borderWidth: 1, overflow: 'hidden' },
  tableHint: { fontSize: 10, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6 },
  emptyBox: { padding: 24, alignItems: 'center', gap: 6 },
  emptyTitle: { fontSize: 14, fontWeight: '700', marginTop: 4 },
  emptyDesc: { fontSize: 11, textAlign: 'center', lineHeight: 16 },
  tableRow: { flexDirection: 'row', borderBottomWidth: 1, paddingVertical: 10, paddingHorizontal: 10, alignItems: 'center' },
  tableHeader: { backgroundColor: '#0F172A' },
  th: { color: '#E2E8F0', fontSize: 10, fontWeight: '800', textTransform: 'uppercase' },
  colPid: { width: 72 },
  colNum: { width: 48 },
  colMs: { width: 72 },
  colFail: { width: 68 },
  cellPid: { fontSize: 11, fontWeight: '800', fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  cellMono: { fontSize: 11, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  actionsRow: { flexDirection: 'row', gap: 10 },
  actionBtnPrimary: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    backgroundColor: '#00B4FF',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 10,
  },
  actionBtnPrimaryText: { color: '#04131A', fontSize: 12, fontWeight: '800' },
  actionBtnSecondary: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 10,
  },
  actionBtnSecondaryText: { fontSize: 11, fontWeight: '700', textAlign: 'center' },
  actionBtnSmall: {
    width: 44,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewBox: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 8 },
  previewTitle: { fontSize: 11, fontWeight: '700' },
  previewText: { fontSize: 10, lineHeight: 16, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
});
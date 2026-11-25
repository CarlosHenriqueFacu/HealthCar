import { MaterialCommunityIcons, MaterialIcons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { useEffect, useMemo, useState } from 'react';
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
import { DtcTestResultRow, runDtcTestSuite } from '@/utils/dtcParser';
import { getDeviceEnvironmentInfo } from '@/utils/obdTelemetryMetrics';

interface DtcTestSuiteModalProps {
  visible: boolean;
  onClose: () => void;
}

function escapeCsv(value: string): string {
  const safe = value.replace(/"/g, '""');
  return `"${safe}"`;
}

export function DtcTestSuiteModal({ visible, onClose }: DtcTestSuiteModalProps) {
  const { theme, language } = useApp();
  const isDark = theme === 'dark';

  const bgColor = isDark ? '#0A0A0F' : '#F1F5F9';
  const cardColor = isDark ? '#12141A' : '#FFFFFF';
  const textColor = isDark ? '#F0F2FF' : '#0F172A';
  const subTextColor = isDark ? '#8892A4' : '#64748B';
  const borderColor = isDark ? '#1E2235' : '#E2E8F0';
  const rowAltColor = isDark ? '#161A24' : '#F8FAFC';

  const [results, setResults] = useState<DtcTestResultRow[]>([]);
  const [executedAt, setExecutedAt] = useState<string>('');
  const [previewFormat, setPreviewFormat] = useState<'none' | 'txt' | 'csv'>('none');

  const env = useMemo(() => getDeviceEnvironmentInfo(), []);
  const appVersion = Constants.expoConfig?.version ?? '1.0.0';
  const androidBuild = (Constants.expoConfig?.android as { versionCode?: number } | undefined)?.versionCode ?? 1;
  const appBuildLabel = `HealthCar v${appVersion} (Build ${androidBuild}) · ${env.androidVersion}`;

  const executeSuite = () => {
    const run = runDtcTestSuite(language);
    setResults(run);
    setExecutedAt(new Date().toLocaleString(language === 'en' ? 'en-US' : 'pt-BR'));
  };

  useEffect(() => {
    if (visible) {
      executeSuite();
      setPreviewFormat('none');
    }
  }, [visible, language]);

  const passedCount = useMemo(() => results.filter((r) => r.passed).length, [results]);
  const failedCount = results.length - passedCount;
  const allPassed = results.length > 0 && failedCount === 0;

  const txtReport = useMemo(() => {
    const header = [
      '=== HEALTHCAR - BATERIA DE TESTES DTC (OBD-II MODO 03 / H01) ===',
      `Versao/Build: ${appBuildLabel}`,
      `Dispositivo:  ${env.deviceModel}`,
      `Executado em: ${executedAt}`,
      `Resultado: ${passedCount}/${results.length} PASS (${failedCount} FAIL)`,
      'Parser validado: src/utils/dtcParser.ts (parseDtcResponse)',
      '----------------------------------------------------------------',
    ];
    const body = results.map(
      (r) =>
        `[${r.passed ? 'PASS' : 'FAIL'}] ${r.id} - ${r.name}\n` +
        `  Bytes brutos: ${r.rawDisplay}\n` +
        `  Esperado:     ${r.expectedDisplay}\n` +
        `  Obtido:       ${r.actualDisplay}`,
    );
    return [...header, ...body].join('\n');
  }, [appBuildLabel, env.deviceModel, executedAt, passedCount, failedCount, results]);

  const csvReport = useMemo(() => {
    const meta = [
      `# HealthCar DTC Test Suite (H01) - ${appBuildLabel} - ${env.deviceModel} - ${executedAt} - ${passedCount}/${results.length} PASS`,
      'ID,Caso,Bytes brutos,Esperado,Obtido,Status',
    ];
    const rows = results.map((r) =>
      [
        escapeCsv(r.id),
        escapeCsv(r.name),
        escapeCsv(r.rawDisplay),
        escapeCsv(r.expectedDisplay),
        escapeCsv(r.actualDisplay),
        escapeCsv(r.passed ? 'PASS' : 'FAIL'),
      ].join(','),
    );
    return [...meta, ...rows].join('\n');
  }, [appBuildLabel, env.deviceModel, executedAt, passedCount, results]);

  const handleShare = async (format: 'txt' | 'csv') => {
    try {
      const content = format === 'txt' ? txtReport : csvReport;
      await Share.share({
        title: `HealthCar_Relatorio_DTC_H01.${format}`,
        message: content,
      });
    } catch {
      Alert.alert('Aviso', 'Não foi possível abrir o compartilhamento. Use o botão "Ver Texto Copiável".');
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { backgroundColor: bgColor }]}>
        {/* Cabeçalho */}
        <View style={[styles.header, { backgroundColor: cardColor, borderBottomColor: borderColor }]}>
          <View style={styles.headerLeft}>
            <MaterialCommunityIcons name="flask-outline" size={22} color="#00B4FF" />
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: textColor }]} numberOfLines={1}>
                Bateria de Testes DTC (Simulador)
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
          {/* Resumo da execução */}
          <View style={[styles.summaryCard, { backgroundColor: cardColor, borderColor }]}>
            <View style={styles.summaryTop}>
              <View>
                <Text style={[styles.summaryLabel, { color: subTextColor }]}>VALIDAÇÃO PONTA A PONTA (MODO 03 · H01)</Text>
                <Text style={[styles.summaryScore, { color: allPassed ? '#00E676' : '#FF3D57' }]}>
                  {passedCount} / {results.length} PASS
                </Text>
                <Text style={[styles.summaryMeta, { color: subTextColor }]}>Executado em {executedAt}</Text>
              </View>
              <View style={[styles.statusPill, { backgroundColor: allPassed ? '#00E67622' : '#FF3D5722' }]}>
                <MaterialIcons name={allPassed ? 'verified' : 'error-outline'} size={18} color={allPassed ? '#00E676' : '#FF3D57'} />
                <Text style={[styles.statusPillText, { color: allPassed ? '#00E676' : '#FF3D57' }]}>
                  {allPassed ? 'APROVADO' : `${failedCount} FALHA(S)`}
                </Text>
              </View>
            </View>
            <Text style={[styles.parserNote, { color: subTextColor }]}>
              Parser real em produção: <Text style={{ color: '#00B4FF', fontWeight: '700' }}>parseDtcResponse()</Text> em src/utils/dtcParser.ts
            </Text>
          </View>

          {/* Tabela rolável horizontalmente para print limpo */}
          <View style={[styles.tableCard, { backgroundColor: cardColor, borderColor }]}>
            <Text style={[styles.tableHint, { color: subTextColor }]}>
              Arraste a tabela para o lado para visualizar todas as colunas
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={true}>
              <View>
                <View style={[styles.tableRow, styles.tableHeader, { borderBottomColor: borderColor }]}>
                  <Text style={[styles.th, styles.colCase]}>Caso</Text>
                  <Text style={[styles.th, styles.colRaw]}>Bytes brutos</Text>
                  <Text style={[styles.th, styles.colExpected]}>Esperado</Text>
                  <Text style={[styles.th, styles.colActual]}>Obtido</Text>
                  <Text style={[styles.th, styles.colStatus]}>Status</Text>
                </View>

                {results.map((row, idx) => (
                  <View
                    key={row.id}
                    style={[
                      styles.tableRow,
                      {
                        backgroundColor: idx % 2 === 1 ? rowAltColor : 'transparent',
                        borderBottomColor: borderColor,
                      },
                    ]}
                  >
                    <View style={styles.colCase}>
                      <Text style={[styles.cellId, { color: '#00B4FF' }]}>{row.id}</Text>
                      <Text style={[styles.cellText, { color: textColor }]}>{row.name}</Text>
                    </View>
                    <Text style={[styles.cellMono, styles.colRaw, { color: subTextColor }]}>{row.rawDisplay}</Text>
                    <Text style={[styles.cellText, styles.colExpected, { color: textColor }]}>{row.expectedDisplay}</Text>
                    <Text style={[styles.cellText, styles.colActual, { color: textColor }]}>{row.actualDisplay}</Text>
                    <View style={[styles.colStatus, { justifyContent: 'center' }]}>
                      <View style={[styles.badge, { backgroundColor: row.passed ? '#00E67622' : '#FF3D5722' }]}>
                        <Text style={[styles.badgeText, { color: row.passed ? '#00E676' : '#FF3D57' }]}>
                          {row.passed ? 'PASS' : 'FAIL'}
                        </Text>
                      </View>
                    </View>
                  </View>
                ))}
              </View>
            </ScrollView>
          </View>

          {/* Ações de Relatório */}
          <View style={styles.actionsRow}>
            <Pressable
              onPress={() => void handleShare('txt')}
              style={({ pressed }) => [styles.actionBtnPrimary, pressed && { opacity: 0.8 }]}
            >
              <MaterialIcons name="share" size={18} color="#04131A" />
              <Text style={styles.actionBtnPrimaryText}>Compartilhar TXT</Text>
            </Pressable>

            <Pressable
              onPress={() => void handleShare('csv')}
              style={({ pressed }) => [styles.actionBtnSecondary, { borderColor: '#00B4FF' }, pressed && { opacity: 0.8 }]}
            >
              <MaterialIcons name="table-chart" size={18} color="#00B4FF" />
              <Text style={[styles.actionBtnSecondaryText, { color: '#00B4FF' }]}>Compartilhar CSV</Text>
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
                    ? 'Alternar para CSV Copiável'
                    : 'Ocultar Prévia'}
              </Text>
            </Pressable>

            <Pressable
              onPress={executeSuite}
              style={({ pressed }) => [styles.actionBtnSmall, { borderColor }, pressed && { opacity: 0.8 }]}
            >
              <MaterialIcons name="refresh" size={18} color={textColor} />
            </Pressable>
          </View>

          {previewFormat !== 'none' && (
            <View style={[styles.previewBox, { backgroundColor: cardColor, borderColor }]}>
              <Text style={[styles.previewTitle, { color: '#00B4FF' }]}>
                Prévia {previewFormat.toUpperCase()} (pressione e segure o texto para copiar)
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
  title: { fontSize: 16, fontWeight: '800' },
  subtitle: { fontSize: 11, marginTop: 2 },
  closeBtn: { width: 36, height: 36, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  scroll: { flex: 1 },
  scrollContent: { padding: 16, paddingBottom: 40, gap: 14 },
  summaryCard: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 10 },
  summaryTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  summaryLabel: { fontSize: 10, fontWeight: '700', letterSpacing: 0.6 },
  summaryScore: { fontSize: 22, fontWeight: '800', marginTop: 3 },
  summaryMeta: { fontSize: 11, marginTop: 2 },
  statusPill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10 },
  statusPillText: { fontSize: 11, fontWeight: '800' },
  parserNote: { fontSize: 11, lineHeight: 16 },
  tableCard: { borderRadius: 16, borderWidth: 1, overflow: 'hidden' },
  tableHint: { fontSize: 10, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6 },
  tableRow: { flexDirection: 'row', borderBottomWidth: 1, paddingVertical: 10, paddingHorizontal: 10, alignItems: 'flex-start' },
  tableHeader: { backgroundColor: '#0F172A' },
  th: { color: '#E2E8F0', fontSize: 11, fontWeight: '800', textTransform: 'uppercase' },
  colCase: { width: 175, paddingRight: 10 },
  colRaw: { width: 195, paddingRight: 10 },
  colExpected: { width: 175, paddingRight: 10 },
  colActual: { width: 175, paddingRight: 10 },
  colStatus: { width: 68, alignItems: 'center' },
  cellId: { fontSize: 10, fontWeight: '800', marginBottom: 2 },
  cellText: { fontSize: 11, lineHeight: 16 },
  cellMono: { fontSize: 10, lineHeight: 15, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  badgeText: { fontSize: 10, fontWeight: '800' },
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
    paddingHorizontal: 12,
  },
  actionBtnPrimaryText: { color: '#04131A', fontSize: 13, fontWeight: '800' },
  actionBtnSecondary: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 12,
  },
  actionBtnSecondaryText: { fontSize: 12, fontWeight: '700' },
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
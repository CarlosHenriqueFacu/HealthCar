import { MaterialCommunityIcons, MaterialIcons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { useMemo, useState } from 'react';
import {
    ActivityIndicator,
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
import { useAuth } from '@/contexts/AuthContext';
import { getDeviceEnvironmentInfo } from '@/utils/obdTelemetryMetrics';
import {
    buildSecuritySyncCsvReport,
    buildSecuritySyncTxtReport,
    runSecurityAndSyncSuite,
    type SecuritySyncSuiteReport,
} from '@/utils/securitySyncTestSuite';

interface SecuritySyncTestModalProps {
  visible: boolean;
  onClose: () => void;
}

export function SecuritySyncTestModal({ visible, onClose }: SecuritySyncTestModalProps) {
  const { theme } = useApp();
  const { user } = useAuth();
  const isDark = theme === 'dark';

  const bgColor = isDark ? '#0A0A0F' : '#F1F5F9';
  const cardColor = isDark ? '#12141A' : '#FFFFFF';
  const textColor = isDark ? '#F0F2FF' : '#0F172A';
  const subTextColor = isDark ? '#8892A4' : '#64748B';
  const borderColor = isDark ? '#1E2235' : '#E2E8F0';
  const rowAltColor = isDark ? '#161A24' : '#F8FAFC';

  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState('');
  const [report, setReport] = useState<SecuritySyncSuiteReport | null>(null);
  const [previewFormat, setPreviewFormat] = useState<'none' | 'txt' | 'csv'>('none');

  const env = useMemo(() => getDeviceEnvironmentInfo(), []);
  const appVersion = Constants.expoConfig?.version ?? '1.0.0';
  const androidBuild =
    (Constants.expoConfig?.android as { versionCode?: number } | undefined)?.versionCode ?? 1;
  const appBuildLabel = `HealthCar v${appVersion} (Build ${androidBuild}) · ${env.androidVersion}`;

  const handleRunSuite = async () => {
    if (!user?.uid) {
      Alert.alert(
        'Conta necessária',
        'Entre na sua conta autenticada (Conta A) com acesso à internet para executar a bateria H04.',
      );
      return;
    }

    setRunning(true);
    setPreviewFormat('none');
    setStage('Iniciando bateria Segurança & Sync (H04)...');

    try {
      const result = await runSecurityAndSyncSuite(user.uid, user.email, (nextStage) => {
        setStage(nextStage);
      });
      setReport(result);
    } catch (error) {
      Alert.alert(
        'Erro na execução',
        error instanceof Error ? error.message : 'Falha inesperada ao executar a bateria H04.',
      );
    } finally {
      setRunning(false);
      setStage('');
    }
  };

  const txtReport = useMemo(
    () => (report ? buildSecuritySyncTxtReport(report, appBuildLabel) : ''),
    [report, appBuildLabel],
  );
  const csvReport = useMemo(
    () => (report ? buildSecuritySyncCsvReport(report, appBuildLabel) : ''),
    [report, appBuildLabel],
  );

  const handleShare = async (format: 'txt' | 'csv') => {
    if (!report) return;
    try {
      await Share.share({
        title: `HealthCar_Relatorio_Seguranca_Sync_H04.${format}`,
        message: format === 'txt' ? txtReport : csvReport,
      });
    } catch {
      Alert.alert('Aviso', 'Não foi possível abrir o compartilhamento. Use "Ver Texto Copiável".');
    }
  };

  const allPassed = Boolean(report && report.results.length > 0 && report.failedCount === 0);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { backgroundColor: bgColor }]}>
        {/* Cabeçalho */}
        <View style={[styles.header, { backgroundColor: cardColor, borderBottomColor: borderColor }]}>
          <View style={styles.headerLeft}>
            <MaterialCommunityIcons name="shield-check-outline" size={22} color="#00B4FF" />
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: textColor }]} numberOfLines={1}>
                Segurança e Sync (H04)
              </Text>
              <Text style={[styles.subtitle, { color: subTextColor }]} numberOfLines={1}>
                {appBuildLabel}
              </Text>
            </View>
          </View>
          <Pressable
            onPress={onClose}
            disabled={running}
            style={({ pressed }) => [
              styles.closeBtn,
              { borderColor },
              pressed && { opacity: 0.7 },
              running && { opacity: 0.4 },
            ]}
          >
            <MaterialIcons name="close" size={20} color={textColor} />
          </Pressable>
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {/* Card Resumo / Execução */}
          <View style={[styles.summaryCard, { backgroundColor: cardColor, borderColor }]}>
            <Text style={[styles.summaryLabel, { color: subTextColor }]}>
              FIRESTORE RULES + SYNC OFFLINE/SQLITE (H04 · RELATÓRIO SANITIZADO)
            </Text>
            <Text style={[styles.deviceInfo, { color: textColor }]}>
              {env.deviceModel} · {env.androidVersion}
            </Text>

            {report ? (
              <>
                <View style={styles.summaryTop}>
                  <View>
                    <Text
                      style={[
                        styles.summaryScore,
                        { color: allPassed ? '#00E676' : '#FF3D57' },
                      ]}
                    >
                      {report.passedCount} / {report.results.length} PASS
                    </Text>
                    <Text style={[styles.summaryMeta, { color: subTextColor }]}>
                      Executado em {report.executedAt}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.statusPill,
                      { backgroundColor: allPassed ? '#00E67622' : '#FF3D5722' },
                    ]}
                  >
                    <MaterialIcons
                      name={allPassed ? 'verified-user' : 'error-outline'}
                      size={18}
                      color={allPassed ? '#00E676' : '#FF3D57'}
                    />
                    <Text
                      style={[
                        styles.statusPillText,
                        { color: allPassed ? '#00E676' : '#FF3D57' },
                      ]}
                    >
                      {allPassed ? 'APROVADO' : `${report.failedCount} FALHA(S)`}
                    </Text>
                  </View>
                </View>

                <View
                  style={[
                    styles.policyBox,
                    { backgroundColor: isDark ? '#191D26' : '#F1F5F9', borderColor },
                  ]}
                >
                  <Text style={[styles.policyLabel, { color: '#00B4FF' }]}>
                    Política de conflito observada (Cenário 5):
                  </Text>
                  <Text style={[styles.policyText, { color: textColor }]}>
                    {report.conflictPolicyObserved}
                  </Text>
                </View>
              </>
            ) : (
              <Text style={[styles.summaryMeta, { color: subTextColor }]}>
                Executa 14 testes reais contra o Firestore publicado e o SQLite/sync.ts (isolamento Conta A/B, criação offline, idempotência, deletedAt e edição concorrente). Registros temporários são limpos automaticamente ao final.
              </Text>
            )}

            <Pressable
              onPress={() => void handleRunSuite()}
              disabled={running}
              style={({ pressed }) => [
                styles.runBtn,
                pressed && { opacity: 0.85 },
                running && { opacity: 0.65 },
              ]}
            >
              {running ? (
                <ActivityIndicator size="small" color="#04131A" />
              ) : (
                <MaterialCommunityIcons name="play-circle-outline" size={20} color="#04131A" />
              )}
              <Text style={styles.runBtnText}>
                {running
                  ? stage || 'Executando bateria H04...'
                  : report
                    ? 'Executar Bateria Novamente'
                    : 'Executar Bateria Segurança e Sync (H04)'}
              </Text>
            </Pressable>
          </View>

          {/* Tabela de Resultados */}
          {report && (
            <>
              <View style={[styles.tableCard, { backgroundColor: cardColor, borderColor }]}>
                <Text style={[styles.tableHint, { color: subTextColor }]}>
                  UIDs e e-mails mascarados · Arraste para o lado para ver todas as colunas
                </Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={true}>
                  <View>
                    <View
                      style={[
                        styles.tableRow,
                        styles.tableHeader,
                        { borderBottomColor: borderColor },
                      ]}
                    >
                      <Text style={[styles.th, styles.colCase]}>Cenário</Text>
                      <Text style={[styles.th, styles.colScope]}>Escopo</Text>
                      <Text style={[styles.th, styles.colExpected]}>Esperado</Text>
                      <Text style={[styles.th, styles.colEvidence]}>Evidência (Real)</Text>
                      <Text style={[styles.th, styles.colStatus]}>Status</Text>
                    </View>

                    {report.results.map((row, idx) => (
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
                          <Text style={[styles.cellText, { color: textColor }]}>
                            {row.scenario}
                          </Text>
                        </View>
                        <Text style={[styles.cellMono, styles.colScope, { color: subTextColor }]}>
                          {row.scope}
                        </Text>
                        <Text style={[styles.cellText, styles.colExpected, { color: textColor }]}>
                          {row.expected}
                        </Text>
                        <Text style={[styles.cellMono, styles.colEvidence, { color: textColor }]}>
                          {row.evidence}
                        </Text>
                        <View style={[styles.colStatus, { justifyContent: 'center' }]}>
                          <View
                            style={[
                              styles.badge,
                              { backgroundColor: row.passed ? '#00E67622' : '#FF3D5722' },
                            ]}
                          >
                            <Text
                              style={[
                                styles.badgeText,
                                { color: row.passed ? '#00E676' : '#FF3D57' },
                              ]}
                            >
                              {row.passed ? 'PASS' : 'FAIL'}
                            </Text>
                          </View>
                        </View>
                      </View>
                    ))}
                  </View>
                </ScrollView>
              </View>

              {/* Ações de Exportação Sanitizada */}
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
                  style={({ pressed }) => [
                    styles.actionBtnSecondary,
                    { borderColor: '#00B4FF' },
                    pressed && { opacity: 0.8 },
                  ]}
                >
                  <MaterialIcons name="table-chart" size={18} color="#00B4FF" />
                  <Text style={[styles.actionBtnSecondaryText, { color: '#00B4FF' }]}>
                    Compartilhar CSV
                  </Text>
                </Pressable>
              </View>

              <Pressable
                onPress={() =>
                  setPreviewFormat((prev) =>
                    prev === 'txt' ? 'csv' : prev === 'csv' ? 'none' : 'txt',
                  )
                }
                style={({ pressed }) => [
                  styles.actionBtnSecondary,
                  { borderColor },
                  pressed && { opacity: 0.8 },
                ]}
              >
                <MaterialIcons name="content-copy" size={16} color={textColor} />
                <Text style={[styles.actionBtnSecondaryText, { color: textColor }]}>
                  {previewFormat === 'none'
                    ? 'Ver Texto Copiável Sanitizado (TXT/CSV)'
                    : previewFormat === 'txt'
                      ? 'Alternar para CSV Copiável'
                      : 'Ocultar Prévia'}
                </Text>
              </Pressable>

              {previewFormat !== 'none' && (
                <View style={[styles.previewBox, { backgroundColor: cardColor, borderColor }]}>
                  <Text style={[styles.previewTitle, { color: '#00B4FF' }]}>
                    Prévia {previewFormat.toUpperCase()} sanitizada (pressione e segure para copiar)
                  </Text>
                  <Text selectable style={[styles.previewText, { color: textColor }]}>
                    {previewFormat === 'txt' ? txtReport : csvReport}
                  </Text>
                </View>
              )}
            </>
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
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: { flex: 1 },
  scrollContent: { padding: 16, paddingBottom: 40, gap: 14 },
  summaryCard: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 10 },
  summaryLabel: { fontSize: 9, fontWeight: '700', letterSpacing: 0.5 },
  deviceInfo: { fontSize: 13, fontWeight: '700' },
  summaryTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  summaryScore: { fontSize: 22, fontWeight: '800' },
  summaryMeta: { fontSize: 11, lineHeight: 17 },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
  },
  statusPillText: { fontSize: 11, fontWeight: '800' },
  policyBox: { borderRadius: 10, borderWidth: 1, padding: 10, gap: 4 },
  policyLabel: { fontSize: 10, fontWeight: '800' },
  policyText: { fontSize: 11, lineHeight: 16 },
  runBtn: {
    minHeight: 46,
    borderRadius: 12,
    backgroundColor: '#00B4FF',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 12,
    marginTop: 2,
  },
  runBtnText: { color: '#04131A', fontSize: 12, fontWeight: '800', textAlign: 'center', flexShrink: 1 },
  tableCard: { borderRadius: 16, borderWidth: 1, overflow: 'hidden' },
  tableHint: { fontSize: 10, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6 },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 10,
    alignItems: 'flex-start',
  },
  tableHeader: { backgroundColor: '#0F172A' },
  th: { color: '#E2E8F0', fontSize: 10, fontWeight: '800', textTransform: 'uppercase' },
  colCase: { width: 185, paddingRight: 10 },
  colScope: { width: 190, paddingRight: 10 },
  colExpected: { width: 175, paddingRight: 10 },
  colEvidence: { width: 255, paddingRight: 10 },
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
  actionBtnPrimaryText: { color: '#04131A', fontSize: 12, fontWeight: '800' },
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
  previewBox: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 8 },
  previewTitle: { fontSize: 11, fontWeight: '700' },
  previewText: { fontSize: 10, lineHeight: 16, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
});
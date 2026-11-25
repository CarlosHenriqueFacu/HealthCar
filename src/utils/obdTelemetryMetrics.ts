import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import { NativeModules, Platform } from 'react-native';

import { parseDtcResponse } from './dtcParser';

export type ObdMetricStatus = 'ok' | 'no_data' | 'timeout' | 'error';

export interface ObdLatencyRecord {
  sessionId: string;
  deviceModel: string;
  androidVersion: string;
  pid: string;
  tStart: number;
  tEnd: number;
  latencyMs: number;
  nativeLatencyMs: number | null;
  status: ObdMetricStatus;
  isReconnect: boolean;
  source: string;
}

export interface PidLatencyStats {
  pid: string;
  total: number;
  okCount: number;
  noDataCount: number;
  timeoutCount: number;
  errorCount: number;
  failureRatePct: number;
  minMs: number | null;
  medianMs: number | null;
  p95Ms: number | null;
  maxMs: number | null;
}

export interface LatencyReportSummary {
  overall: PidLatencyStats;
  byPid: PidLatencyStats[];
  reconnectSamples: number;
  normalSamples: number;
}

export interface DeviceEnvironmentInfo {
  deviceModel: string;
  androidVersion: string;
}

export interface SendObdOptions {
  command: string;
  sessionId?: string | null;
  isReconnect?: boolean;
  source?: string;
  timeoutMs?: number;
}

export interface SendObdResult {
  raw: string;
  status: ObdMetricStatus;
  latencyMs: number;
  nativeLatencyMs: number | null;
  tStart: number;
  tEnd: number;
}

const STORAGE_KEY = '@healthcar_h03_latency_logs';
const MAX_STORED_RECORDS = 2000;

let memoryLogs: ObdLatencyRecord[] = [];
let hydrated = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function monotonicNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function getDeviceEnvironmentInfo(): DeviceEnvironmentInfo {
  const parts = [Device.manufacturer, Device.modelName].filter(
    (p): p is string => Boolean(p && p.trim()),
  );
  const rawModel = parts.length > 0 ? parts.join(' ') : (Device.deviceName || 'Dispositivo Android');
  // Evita repetir marca quando modelName já começa com manufacturer (ex.: "Samsung SM-...")
  const deviceModel =
    parts.length === 2 && parts[1].toLowerCase().startsWith(parts[0].toLowerCase())
      ? parts[1]
      : rawModel;

  const osVer = Device.osVersion ?? 'Desconhecido';
  const androidVersion =
    Platform.OS === 'android'
      ? `Android ${osVer} (API ${Platform.Version})`
      : `${Device.osName ?? Platform.OS} ${osVer} (${Platform.Version})`;

  return { deviceModel, androidVersion };
}

async function ensureHydrated(): Promise<void> {
  if (hydrated) return;
  hydrated = true;
  try {
    const saved = await AsyncStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        memoryLogs = [...parsed, ...memoryLogs].slice(-MAX_STORED_RECORDS);
      }
    }
  } catch {
    // Falha silenciosa na leitura do histórico local
  }
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(memoryLogs)).catch(() => {});
  }, 800);
}

function appendRecord(record: ObdLatencyRecord): void {
  memoryLogs.push(record);
  if (memoryLogs.length > MAX_STORED_RECORDS) {
    memoryLogs = memoryLogs.slice(-MAX_STORED_RECORDS);
  }
  schedulePersist();
}

export function classifyObdResponseStatus(command: string, raw: string): ObdMetricStatus {
  const cmd = command.trim().toUpperCase();
  const upper = String(raw ?? '').toUpperCase();
  const compact = upper.replace(/[\s\r\n>]/g, '');

  if (!compact || upper.includes('TIMEOUT') || upper.includes('INCOMPLETO')) {
    return 'timeout';
  }
  if (upper.includes('NO DATA') || compact.includes('NODATA')) {
    return 'no_data';
  }
  if (
    upper.includes('UNABLE TO CONNECT') ||
    upper.includes('CAN ERROR') ||
    upper.includes('BUS ERROR') ||
    upper.includes('DATA ERROR') ||
    upper.includes('STOPPED') ||
    upper.includes('ERRO:') ||
    compact === 'ERROR' ||
    compact === '?'
  ) {
    return 'error';
  }

  if (cmd === '03') {
    const parsed = parseDtcResponse(raw);
    if (parsed.status === 'OK') return 'ok';
    if (parsed.status === 'NO_DATA') return 'no_data';
    if (parsed.status === 'TIMEOUT') return 'timeout';
    return 'error';
  }

  if (cmd.startsWith('01') && cmd.length === 4) {
    const expectedHeader = `41${cmd.substring(2)}`;
    return compact.includes(expectedHeader) ? 'ok' : 'error';
  }

  if (cmd === 'ATRV') {
    return /\d+(\.\d+)?/.test(upper) ? 'ok' : 'error';
  }

  // Comandos AT de inicialização/configuração (ATZ, ATE0, ATSP0, etc.)
  return 'ok';
}

/**
 * Executa um comando OBD-II instrumentando a latência real comando-tela (ms)
 * via relógio monotônico (performance.now no JS + SystemClock.elapsedRealtime no Java),
 * totalmente isolada dos intervalos de polling (1,2 s e 5 s).
 */
export async function sendObdCommand(options: SendObdOptions): Promise<SendObdResult> {
  await ensureHydrated();

  const {
    command,
    sessionId = 'sem_sessao',
    isReconnect = false,
    source = 'app',
    timeoutMs = 2500,
  } = options;

  const { OBDBluetooth } = NativeModules;
  const env = getDeviceEnvironmentInfo();
  const pid = command.trim().toUpperCase();
  const tStart = monotonicNow();

  let raw = '';
  let status: ObdMetricStatus = 'error';
  let nativeLatencyMs: number | null = null;
  let caughtError: Error | null = null;

  try {
    const callPromise =
      typeof OBDBluetooth?.sendCommandTimed === 'function'
        ? OBDBluetooth.sendCommandTimed(pid)
        : OBDBluetooth.sendCommand(pid);

    const raced = await Promise.race([
      callPromise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('TIMEOUT_JS')), timeoutMs),
      ),
    ]);

    if (raced && typeof raced === 'object' && 'response' in raced) {
      raw = String((raced as any).response ?? '');
      const nLat = Number((raced as any).latencyMs);
      if (!Number.isNaN(nLat) && nLat >= 0) {
        nativeLatencyMs = round2(nLat);
      }
      const nativeStatus = String((raced as any).status ?? '');
      if (nativeStatus === 'timeout') {
        status = 'timeout';
      } else {
        status = classifyObdResponseStatus(pid, raw);
      }
    } else {
      raw = String(raced ?? '');
      status = classifyObdResponseStatus(pid, raw);
    }
  } catch (err: any) {
    const msg = String(err?.message ?? err ?? 'ERR_UNKNOWN');
    const code = String(err?.code ?? '');
    if (
      msg.toUpperCase().includes('TIMEOUT') ||
      code.toUpperCase().includes('TIMEOUT')
    ) {
      status = 'timeout';
      raw = 'TIMEOUT';
    } else {
      status = 'error';
      raw = `ERROR: ${msg}`;
    }
    caughtError = err instanceof Error ? err : new Error(msg);
  }

  const tEnd = monotonicNow();
  const latencyMs = round2(Math.max(0, tEnd - tStart));

  appendRecord({
    sessionId: sessionId || 'sem_sessao',
    deviceModel: env.deviceModel,
    androidVersion: env.androidVersion,
    pid,
    tStart: round2(tStart),
    tEnd: round2(tEnd),
    latencyMs,
    nativeLatencyMs,
    status,
    isReconnect,
    source,
  });

  if (caughtError && status === 'error') {
    throw caughtError;
  }

  return { raw, status, latencyMs, nativeLatencyMs, tStart: round2(tStart), tEnd: round2(tEnd) };
}

export async function getObdLatencyLogs(): Promise<ObdLatencyRecord[]> {
  await ensureHydrated();
  return [...memoryLogs];
}

export async function clearObdLatencyLogs(): Promise<void> {
  memoryLogs = [];
  hydrated = true;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  await AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
}

function computeStatsForGroup(pid: string, records: ObdLatencyRecord[]): PidLatencyStats {
  const total = records.length;
  let okCount = 0;
  let noDataCount = 0;
  let timeoutCount = 0;
  let errorCount = 0;
  const okLatencies: number[] = [];

  for (const r of records) {
    if (r.status === 'ok') {
      okCount++;
      okLatencies.push(r.latencyMs);
    } else if (r.status === 'no_data') {
      noDataCount++;
    } else if (r.status === 'timeout') {
      timeoutCount++;
    } else {
      errorCount++;
    }
  }

  okLatencies.sort((a, b) => a - b);
  const nOk = okLatencies.length;

  let minMs: number | null = null;
  let medianMs: number | null = null;
  let p95Ms: number | null = null;
  let maxMs: number | null = null;

  if (nOk > 0) {
    minMs = round2(okLatencies[0]);
    maxMs = round2(okLatencies[nOk - 1]);
    medianMs =
      nOk % 2 === 1
        ? round2(okLatencies[Math.floor(nOk / 2)])
        : round2((okLatencies[nOk / 2 - 1] + okLatencies[nOk / 2]) / 2);
    const p95Idx = Math.min(nOk - 1, Math.max(0, Math.ceil(0.95 * nOk) - 1));
    p95Ms = round2(okLatencies[p95Idx]);
  }

  const failureRatePct = total > 0 ? round2(((total - okCount) / total) * 100) : 0;

  return {
    pid,
    total,
    okCount,
    noDataCount,
    timeoutCount,
    errorCount,
    failureRatePct,
    minMs,
    medianMs,
    p95Ms,
    maxMs,
  };
}

export function computeLatencySummary(records: ObdLatencyRecord[]): LatencyReportSummary {
  const grouped = new Map<string, ObdLatencyRecord[]>();
  let reconnectSamples = 0;
  let normalSamples = 0;

  for (const rec of records) {
    if (rec.isReconnect) reconnectSamples++;
    else normalSamples++;

    const list = grouped.get(rec.pid);
    if (list) list.push(rec);
    else grouped.set(rec.pid, [rec]);
  }

  const byPid = Array.from(grouped.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([pid, list]) => computeStatsForGroup(pid, list));

  return {
    overall: computeStatsForGroup('GERAL', records),
    byPid,
    reconnectSamples,
    normalSamples,
  };
}

function escapeCsv(val: string | number | boolean): string {
  const safe = String(val).replace(/"/g, '""');
  return `"${safe}"`;
}

export function buildLatencyCsv(records: ObdLatencyRecord[], appBuildLabel: string): string {
  const env = getDeviceEnvironmentInfo();
  const headerComment = `# HealthCar H03 Latency Log | ${appBuildLabel} | ${env.deviceModel} | ${env.androidVersion}`;
  const columns =
    'sessionId,deviceModel,androidVersion,pid,tStart,tEnd,latencyMs,status,isReconnect';

  const rows = records.map((r) =>
    [
      escapeCsv(r.sessionId),
      escapeCsv(r.deviceModel),
      escapeCsv(r.androidVersion),
      escapeCsv(r.pid),
      r.tStart.toFixed(2),
      r.tEnd.toFixed(2),
      r.latencyMs.toFixed(2),
      escapeCsv(r.status),
      r.isReconnect ? 'true' : 'false',
    ].join(','),
  );

  return [headerComment, columns, ...rows].join('\n');
}

function fmtMs(val: number | null): string {
  return val === null ? '--' : `${val.toFixed(1)} ms`;
}

export function buildLatencySummaryTxt(
  records: ObdLatencyRecord[],
  appBuildLabel: string,
  generatedAt: string,
): string {
  const env = getDeviceEnvironmentInfo();
  const summary = computeLatencySummary(records);
  const g = summary.overall;

  const lines: string[] = [
    '=== HEALTHCAR - RELATORIO DE LATENCIA E PIDS (H03) ===',
    `Versao/Build: ${appBuildLabel}`,
    `Dispositivo:  ${env.deviceModel}`,
    `Sistema:      ${env.androidVersion}`,
    `Gerado em:    ${generatedAt}`,
    'Relogio:      Monotonico (performance.now() + SystemClock.elapsedRealtime())',
    'Escopo:       Latencia real comando-tela (isolada dos ciclos de 1,2 s e 5 s)',
    '----------------------------------------------------------------',
    `GERAL -> N=${g.total} (OK=${g.okCount} | NO_DATA=${g.noDataCount} | TIMEOUT=${g.timeoutCount} | ERROR=${g.errorCount})`,
    `         Normal=${summary.normalSamples} | Reconexao/Init=${summary.reconnectSamples}`,
    `         Min=${fmtMs(g.minMs)} | Mediana=${fmtMs(g.medianMs)} | p95=${fmtMs(g.p95Ms)} | Max=${fmtMs(g.maxMs)} | Falha=${g.failureRatePct.toFixed(1)}%`,
    '----------------------------------------------------------------',
    'POR PID (estatisticas de latencia calculadas sobre amostras OK):',
  ];

  if (summary.byPid.length === 0) {
    lines.push('  Nenhuma amostra registrada ainda. Conecte o scanner OBD-II para coletar.');
  } else {
    for (const row of summary.byPid) {
      lines.push(
        `  ${row.pid.padEnd(6)} | N=${String(row.total).padEnd(4)} | Min=${fmtMs(row.minMs).padEnd(9)} | Med=${fmtMs(row.medianMs).padEnd(9)} | p95=${fmtMs(row.p95Ms).padEnd(9)} | Max=${fmtMs(row.maxMs).padEnd(9)} | Falha=${row.failureRatePct.toFixed(1)}%`,
      );
    }
  }

  return lines.join('\n');
}
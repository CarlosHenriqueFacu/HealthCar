export type DtcLanguage = 'pt' | 'en';
export type DtcParseStatus = 'OK' | 'NO_DATA' | 'TIMEOUT' | 'ERROR';
export type DtcScope = 'generic' | 'manufacturer';
export type DtcSeverity = 'critical' | 'warning';

export interface DtcDictionaryEntry {
  pt: { desc: string; system: string };
  en: { desc: string; system: string };
  severity: DtcSeverity;
}

export interface DtcResolvedMetadata {
  code: string;
  desc: string;
  system: string;
  severity: DtcSeverity;
  scope: DtcScope;
  isMapped: boolean;
}

export interface DtcParseResult {
  status: DtcParseStatus;
  codes: string[];
  protocolHint: 'CAN_ISO_TP' | 'CAN_SINGLE' | 'LEGACY' | 'NONE';
}

export const DEV_MODE_STORAGE_KEY = '@healthcar_dev_mode';

export const DTC_DICTIONARY: Record<string, DtcDictionaryEntry> = {
  P0055: {
    pt: { desc: 'Resistência do aquecedor do sensor de oxigênio (Banco 1, Sensor 3)', system: 'Emissões' },
    en: { desc: 'HO2S heater resistance (Bank 1, Sensor 3)', system: 'Emissions' },
    severity: 'warning',
  },
  P0100: {
    pt: { desc: 'Mau funcionamento do circuito de fluxo de ar (MAF)', system: 'Admissão' },
    en: { desc: 'Mass air flow (MAF) circuit malfunction', system: 'Intake' },
    severity: 'critical',
  },
  P0113: {
    pt: { desc: 'Entrada alta no circuito de temperatura do ar', system: 'Admissão' },
    en: { desc: 'Intake air temperature circuit high input', system: 'Intake' },
    severity: 'warning',
  },
  P0133: {
    pt: { desc: 'Resposta lenta do sensor de oxigênio (O2)', system: 'Emissões' },
    en: { desc: 'O2 sensor circuit slow response', system: 'Emissions' },
    severity: 'warning',
  },
  P0171: {
    pt: { desc: 'Mistura ar/combustível pobre (Banco 1)', system: 'Combustível' },
    en: { desc: 'System too lean (Bank 1)', system: 'Fuel' },
    severity: 'warning',
  },
  P0300: {
    pt: { desc: 'Falha de ignição aleatória detectada', system: 'Motor' },
    en: { desc: 'Random/multiple cylinder misfire detected', system: 'Engine' },
    severity: 'critical',
  },
  P0420: {
    pt: { desc: 'Eficiência do catalisador abaixo do limiar', system: 'Emissões' },
    en: { desc: 'Catalyst system efficiency below threshold', system: 'Emissions' },
    severity: 'warning',
  },
  P0500: {
    pt: { desc: 'Mau funcionamento do sensor de velocidade', system: 'Transmissão' },
    en: { desc: 'Vehicle speed sensor malfunction', system: 'Transmission' },
    severity: 'critical',
  },
};

const DTC_PREFIXES = ['P', 'C', 'B', 'U'] as const;

function hexToBytes(hex: string): number[] {
  const clean = hex.replace(/[^0-9A-F]/gi, '').toUpperCase();
  const bytes: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    bytes.push(parseInt(clean.substring(i, i + 2), 16));
  }
  return bytes;
}

function decodeDtcPair(byte1: number, byte2: number): string | null {
  // 0000 (P0000) é reservado na SAE J2012 como slot vazio / preenchimento
  if (byte1 === 0x00 && byte2 === 0x00) return null;

  const prefix = DTC_PREFIXES[(byte1 >> 6) & 0x03];
  const digit1 = ((byte1 >> 4) & 0x03).toString(10);
  const digit2 = (byte1 & 0x0f).toString(16).toUpperCase();
  const byte2Hex = byte2.toString(16).toUpperCase().padStart(2, '0');
  return `${prefix}${digit1}${digit2}${byte2Hex}`;
}

function extractCodesFromMode03Payload(payload: number[], forceCanFormat: boolean): { codes: string[]; isCan: boolean } {
  const idx43 = payload.indexOf(0x43);
  if (idx43 === -1) return { codes: [], isCan: forceCanFormat };

  const after43 = payload.slice(idx43 + 1);
  if (after43.length === 0) return { codes: [], isCan: forceCanFormat };

  let useCanCountByte = forceCanFormat;

  if (!useCanCountByte) {
    if (after43.length === 1 && after43[0] === 0x00) {
      useCanCountByte = true;
    } else if (after43.length % 2 === 1) {
      // No CAN sem cabeçalho (ATH0): 43 + <qtd> + (2 * qtd) bytes => quantidade ímpar após o 43
      useCanCountByte = true;
    } else {
      // Caso especial: frame com padding explícito 0x55/0xAA após a quantidade declarada
      const possibleCount = after43[0];
      const expectedEnd = 1 + possibleCount * 2;
      if (expectedEnd <= after43.length) {
        const trailing = after43.slice(expectedEnd);
        const hasExplicitFill = trailing.some((b) => b === 0x55 || b === 0xaa);
        const allFill = trailing.every((b) => b === 0x00 || b === 0x55 || b === 0xaa);
        if (hasExplicitFill && allFill) {
          useCanCountByte = true;
        }
      }
    }
  }

  const codes: string[] = [];

  if (useCanCountByte) {
    const declaredCount = after43[0];
    if (declaredCount === 0) return { codes: [], isCan: true };

    const dtcBytes = after43.slice(1);
    const maxPairs = Math.min(declaredCount, Math.floor(dtcBytes.length / 2));
    for (let i = 0; i < maxPairs; i++) {
      const code = decodeDtcPair(dtcBytes[i * 2], dtcBytes[i * 2 + 1]);
      if (code) codes.push(code);
    }
    return { codes, isCan: true };
  }

  // Formato legado (ISO 9141-2 / KWP2000 / SAE J1850): pares de 2 bytes direto após o 43
  for (let i = 0; i + 1 < after43.length; i += 2) {
    const code = decodeDtcPair(after43[i], after43[i + 1]);
    if (code) codes.push(code);
  }
  return { codes, isCan: false };
}

/**
 * Parser real de produção para respostas OBD-II Modo 03 (ELM327 / CAN ISO 15765-4 e protocolos legados).
 * Usado tanto pelo Scanner Bluetooth quanto pela Bateria de Testes DTC (H01).
 */
export function parseDtcResponse(rawResponse: string): DtcParseResult {
  if (!rawResponse || !String(rawResponse).trim()) {
    return { status: 'TIMEOUT', codes: [], protocolHint: 'NONE' };
  }

  const upper = String(rawResponse).toUpperCase();
  if (upper.includes('TIMEOUT') || upper.includes('INCOMPLETO')) {
    return { status: 'TIMEOUT', codes: [], protocolHint: 'NONE' };
  }

  const lines = upper
    .replace(/>/g, '\n')
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean);

  let sawNoData = false;
  let sawError = false;
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.includes('NO DATA') || line === 'NODATA') {
      sawNoData = true;
      continue;
    }
    if (
      line.includes('UNABLE TO CONNECT') ||
      line.includes('CAN ERROR') ||
      line.includes('BUS ERROR') ||
      line.includes('DATA ERROR') ||
      line.includes('STOPPED') ||
      line === 'ERROR' ||
      line === '?'
    ) {
      sawError = true;
      continue;
    }
    if (
      line.startsWith('SEARCHING') ||
      line.startsWith('BUS INIT') ||
      line === 'OK' ||
      line === '03'
    ) {
      continue;
    }
    dataLines.push(line);
  }

  if (dataLines.length === 0) {
    return {
      status: sawNoData ? 'NO_DATA' : sawError ? 'ERROR' : 'NO_DATA',
      codes: [],
      protocolHint: 'NONE',
    };
  }

  // 1) CAN com cabeçalho (ATH1): 11-bit (7E8..7EF) ou 29-bit (18DAF1xx) + PCI ISO-TP
  const canHeaderRegex = /^(7E[8-9A-F]|18DAF1[0-9A-F]{2})(?:\s+([0-9A-F\s]+)|([0-9A-F]{4,}))$/;
  const canMatches = dataLines
    .map((line) => line.match(canHeaderRegex))
    .filter((m): m is RegExpMatchArray => m !== null);

  if (canMatches.length > 0) {
    const singlePayloads: number[][] = [];
    const multiBuffers: Record<string, { totalLen: number; bytes: number[] }> = {};

    for (const match of canMatches) {
      const ecuId = match[1];
      const bytes = hexToBytes(match[2] || match[3] || '');
      if (bytes.length < 2) continue;

      const pci = bytes[0];
      const frameType = pci & 0xf0;

      if (frameType === 0x00) {
        // Single Frame: PCI = 0x0L (L = tamanho exato do payload sem padding 0x55/0x00)
        const payloadLen = pci & 0x0f;
        singlePayloads.push(bytes.slice(1, 1 + payloadLen));
      } else if (frameType === 0x10 && bytes.length >= 3) {
        // First Frame: PCI = 0x1H 0xLL (12 bits de tamanho total do payload)
        const totalLen = ((pci & 0x0f) << 8) | bytes[1];
        multiBuffers[ecuId] = { totalLen, bytes: bytes.slice(2) };
      } else if (frameType === 0x20 && multiBuffers[ecuId]) {
        // Consecutive Frame: PCI = 0x2N
        multiBuffers[ecuId].bytes.push(...bytes.slice(1));
      }
    }

    const allPayloads: number[][] = [...singlePayloads];
    for (const buf of Object.values(multiBuffers)) {
      allPayloads.push(buf.bytes.slice(0, buf.totalLen));
    }

    const codes: string[] = [];
    for (const payload of allPayloads) {
      const extracted = extractCodesFromMode03Payload(payload, true);
      codes.push(...extracted.codes);
    }

    return {
      status: 'OK',
      codes: Array.from(new Set(codes)),
      protocolHint: 'CAN_ISO_TP',
    };
  }

  // 2) Multi-frame ELM327 sem cabeçalho (ATH0): linha de tamanho (ex: 00A) + linhas 0:, 1:, 2:...
  const indexedLineRegex = /^([0-9A-F]):\s*([0-9A-F\s]+)$/;
  const lengthLineRegex = /^[0-9A-F]{3}$/;
  const hasIndexedLines = dataLines.some((line) => indexedLineRegex.test(line));

  if (hasIndexedLines) {
    let declaredLen: number | null = null;
    const assembled: number[] = [];

    for (const line of dataLines) {
      if (lengthLineRegex.test(line)) {
        declaredLen = parseInt(line, 16);
        continue;
      }
      const match = line.match(indexedLineRegex);
      if (match) {
        assembled.push(...hexToBytes(match[2]));
      }
    }

    const payload = declaredLen !== null && declaredLen > 0 ? assembled.slice(0, declaredLen) : assembled;
    const extracted = extractCodesFromMode03Payload(payload, true);
    return {
      status: 'OK',
      codes: Array.from(new Set(extracted.codes)),
      protocolHint: 'CAN_ISO_TP',
    };
  }

  // 3) Frame simples sem cabeçalho (CAN ou Legado)
  const codes: string[] = [];
  let foundMode43 = false;
  let detectedCan = false;

  for (const line of dataLines) {
    const bytes = hexToBytes(line);
    if (bytes.indexOf(0x43) === -1) continue;
    foundMode43 = true;
    const extracted = extractCodesFromMode03Payload(bytes, false);
    if (extracted.isCan) detectedCan = true;
    codes.push(...extracted.codes);
  }

  if (!foundMode43) {
    return {
      status: sawNoData ? 'NO_DATA' : 'ERROR',
      codes: [],
      protocolHint: 'NONE',
    };
  }

  return {
    status: 'OK',
    codes: Array.from(new Set(codes)),
    protocolHint: detectedCan ? 'CAN_SINGLE' : 'LEGACY',
  };
}

export function parseDTC(response: string): string[] {
  return parseDtcResponse(response).codes;
}

export function classifyDtcScope(code: string): DtcScope {
  // Pela SAE J2012, o 2º dígito '1' ou '2' (e P30xx-P33xx) indica código específico do fabricante
  const secondDigit = code[1];
  if (secondDigit === '1' || secondDigit === '2') return 'manufacturer';
  return 'generic';
}

export function resolveDtcMetadata(code: string, language: DtcLanguage = 'pt'): DtcResolvedMetadata {
  const entry = DTC_DICTIONARY[code];
  const scope = classifyDtcScope(code);

  if (entry) {
    return {
      code,
      desc: entry[language].desc,
      system: entry[language].system,
      severity: entry.severity,
      scope,
      isMapped: true,
    };
  }

  const systemByPrefix: Record<string, { pt: string; en: string }> = {
    P: { pt: 'Motor / Transmissão (Powertrain)', en: 'Engine / Transmission (Powertrain)' },
    C: { pt: 'Chassi / ABS / Direção', en: 'Chassis / ABS / Steering' },
    B: { pt: 'Carroceria / Airbags (Body)', en: 'Body / Airbags' },
    U: { pt: 'Rede de Comunicação CAN', en: 'CAN Network Communication' },
  };

  const sys = systemByPrefix[code[0]] ?? {
    pt: 'Injeção Eletrônica / ECU',
    en: 'Electronic Injection / ECU',
  };

  if (scope === 'manufacturer') {
    return {
      code,
      desc:
        language === 'en'
          ? `Manufacturer-specific fault code (${code[0]}${code[1]}xxx)`
          : `Código específico do fabricante (${code[0]}${code[1]}xxx)`,
      system: sys[language],
      severity: 'warning',
      scope: 'manufacturer',
      isMapped: false,
    };
  }

  return {
    code,
    desc:
      language === 'en'
        ? 'Unmapped generic OBD-II fault code'
        : 'Código OBD-II genérico não mapeado no dicionário local',
    system: sys[language],
    severity: 'warning',
    scope: 'generic',
    isMapped: false,
  };
}

// =========================================================
// BATERIA DE TESTES DTC (VALIDAÇÃO PONTA A PONTA - H01)
// =========================================================

export interface DtcTestCase {
  id: string;
  name: string;
  rawInput: string;
  expectedStatus: DtcParseStatus;
  expectedCodes: string[];
  expectedScope?: DtcScope;
  expectedMapped?: boolean;
}

export interface DtcTestResultRow {
  id: string;
  name: string;
  rawDisplay: string;
  expectedDisplay: string;
  actualDisplay: string;
  passed: boolean;
}

export const DTC_TEST_CASES: DtcTestCase[] = [
  {
    id: 'C01',
    name: '1. Nenhum código armazenado (CAN)',
    rawInput: '7E8 02 43 00 55 55 55 55',
    expectedStatus: 'OK',
    expectedCodes: [],
  },
  {
    id: 'C02',
    name: '2a. Código genérico conhecido (P0420)',
    rawInput: '43 01 04 20',
    expectedStatus: 'OK',
    expectedCodes: ['P0420'],
    expectedScope: 'generic',
    expectedMapped: true,
  },
  {
    id: 'C03',
    name: '2b. Código genérico conhecido (P0300)',
    rawInput: '43 01 03 00',
    expectedStatus: 'OK',
    expectedCodes: ['P0300'],
    expectedScope: 'generic',
    expectedMapped: true,
  },
  {
    id: 'C04',
    name: '3. Múltiplos códigos na mesma resposta',
    rawInput: '43 02 04 20 03 00',
    expectedStatus: 'OK',
    expectedCodes: ['P0420', 'P0300'],
  },
  {
    id: 'C05',
    name: '4a. Multi-frame CAN (ELM327 0:/1:)',
    rawInput: '00A\r\n0: 43 04 04 20 03 00\r\n1: 01 71 01 33 55 55 55',
    expectedStatus: 'OK',
    expectedCodes: ['P0420', 'P0300', 'P0171', 'P0133'],
  },
  {
    id: 'C06',
    name: '4b. Multi-frame CAN com cabeçalho (7E8)',
    rawInput: '7E8 10 0A 43 04 04 20 03 00\r\n7E8 21 01 71 01 33 55 55 55',
    expectedStatus: 'OK',
    expectedCodes: ['P0420', 'P0300', 'P0171', 'P0133'],
  },
  {
    id: 'C07',
    name: '5a. Cabeçalho + padding 0x55 c/ P0055 real',
    rawInput: '7E8 04 43 01 00 55 55 55',
    expectedStatus: 'OK',
    expectedCodes: ['P0055'],
    expectedMapped: true,
  },
  {
    id: 'C08',
    name: '5b. Cabeçalho + padding 0x00 c/ P0055 real',
    rawInput: '7E8 04 43 01 00 55 00 00',
    expectedStatus: 'OK',
    expectedCodes: ['P0055'],
    expectedMapped: true,
  },
  {
    id: 'C09',
    name: '6a. Resposta NO DATA da ECU',
    rawInput: 'NO DATA\r\n>',
    expectedStatus: 'NO_DATA',
    expectedCodes: [],
  },
  {
    id: 'C10',
    name: '6b. Timeout de comunicação da ECU',
    rawInput: 'TIMEOUT_ECU',
    expectedStatus: 'TIMEOUT',
    expectedCodes: [],
  },
  {
    id: 'C11',
    name: '7a. Código genérico desconhecido/não mapeado',
    rawInput: '43 01 09 99',
    expectedStatus: 'OK',
    expectedCodes: ['P0999'],
    expectedScope: 'generic',
    expectedMapped: false,
  },
  {
    id: 'C12',
    name: '7b. Faixa fabricante (P1xxx, C1xxx, B1xxx)',
    rawInput: '7E8 10 08 43 03 12 34 52 11\r\n7E8 21 90 01 55 55 55 55 55',
    expectedStatus: 'OK',
    expectedCodes: ['P1234', 'C1211', 'B1001'],
    expectedScope: 'manufacturer',
    expectedMapped: false,
  },
];

export function runDtcTestSuite(language: DtcLanguage = 'pt'): DtcTestResultRow[] {
  return DTC_TEST_CASES.map((tc) => {
    const parsed = parseDtcResponse(tc.rawInput);
    const metas = parsed.codes.map((code) => resolveDtcMetadata(code, language));

    const statusMatch = parsed.status === tc.expectedStatus;
    const codesMatch =
      parsed.codes.length === tc.expectedCodes.length &&
      parsed.codes.every((code, idx) => code === tc.expectedCodes[idx]);

    const scopeMatch =
      tc.expectedScope === undefined ||
      (metas.length > 0 && metas.every((m) => m.scope === tc.expectedScope));

    const mappedMatch =
      tc.expectedMapped === undefined ||
      (metas.length > 0 && metas.every((m) => m.isMapped === tc.expectedMapped));

    const passed = statusMatch && codesMatch && scopeMatch && mappedMatch;

    const formatTag = (scope?: DtcScope, mapped?: boolean) => {
      const tags: string[] = [];
      if (scope === 'manufacturer') tags.push('Fabricante');
      if (mapped === false && scope !== 'manufacturer') tags.push('Não mapeado');
      if (mapped === true) tags.push('Mapeado');
      return tags.length > 0 ? ` (${tags.join(', ')})` : '';
    };

    const expectedList = tc.expectedCodes.length > 0 ? tc.expectedCodes.join(', ') : 'Nenhum';
    const actualList = parsed.codes.length > 0 ? parsed.codes.join(', ') : 'Nenhum';

    const actualTag =
      metas.length > 0 && (tc.expectedScope !== undefined || tc.expectedMapped !== undefined)
        ? formatTag(metas[0].scope, metas[0].isMapped)
        : '';

    return {
      id: tc.id,
      name: tc.name,
      rawDisplay: tc.rawInput.replace(/\r\n/g, ' | '),
      expectedDisplay: `${tc.expectedStatus}: ${expectedList}${formatTag(tc.expectedScope, tc.expectedMapped)}`,
      actualDisplay: `${parsed.status}: ${actualList}${actualTag}`,
      passed,
    };
  });
}
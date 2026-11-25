import {
    collection,
    deleteDoc,
    disableNetwork,
    doc,
    enableNetwork,
    getDocFromServer,
    getDocsFromServer,
    query,
    serverTimestamp,
    setDoc,
    updateDoc,
    where,
    type DocumentReference,
} from 'firebase/firestore';

import {
    atualizarManutencaoLocal,
    excluirManutencaoLocal,
    obterHistoricoManutencao,
    obterVeiculoLocal,
    openDatabase,
    salvarManutencaoLocal,
} from '@/database/database';
import { getFirebaseFirestore } from '@/services/firebase';
import { synchronizeAccount } from '@/services/sync';
import { getDeviceEnvironmentInfo } from '@/utils/obdTelemetryMetrics';

export interface SecuritySyncTestRow {
  id: string;
  scenario: string;
  scope: string;
  expected: string;
  evidence: string;
  passed: boolean;
}

export interface SecuritySyncSuiteReport {
  executedAt: string;
  results: SecuritySyncTestRow[];
  passedCount: number;
  failedCount: number;
  conflictPolicyObserved: string;
}

const ACCOUNT_B_UID = 'h04_conta_b_isolamento_simulado';

function extractErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code ?? 'unknown-error');
  }
  if (error instanceof Error) return error.message;
  return 'unknown-error';
}

function sanitizeText(
  raw: string,
  realUid: string,
  realEmail?: string | null,
): string {
  let out = raw;
  if (realUid) {
    out = out.split(realUid).join('[UID_CONTA_A]');
  }
  if (realEmail) {
    out = out.split(realEmail).join('[EMAIL_OCULTO]');
  }
  out = out.split(ACCOUNT_B_UID).join('[UID_CONTA_B]');
  return out;
}

async function testDeniedCrudOnRef(
  ref: DocumentReference,
  targetOwnerUid: string,
): Promise<{
  allDenied: boolean;
  readCode: string;
  createCode: string;
  updateCode: string;
  deleteCode: string;
}> {
  const runExpectDenied = async (fn: () => Promise<unknown>): Promise<string> => {
    try {
      await fn();
      return 'ALLOWED_UNEXPECTED';
    } catch (err) {
      return extractErrorCode(err);
    }
  };

  const readCode = await runExpectDenied(() => getDocFromServer(ref));
  const createCode = await runExpectDenied(() =>
    setDoc(ref, {
      ownerUid: targetOwnerUid,
      probe: 'h04_negative_create',
      updatedAt: serverTimestamp(),
    }),
  );
  const updateCode = await runExpectDenied(() =>
    updateDoc(ref, {
      ownerUid: targetOwnerUid,
      probe: 'h04_negative_update',
      updatedAt: serverTimestamp(),
    }),
  );
  const deleteCode = await runExpectDenied(() => deleteDoc(ref));

  const codes = [readCode, createCode, updateCode, deleteCode];
  const allDenied = codes.every((c) => c === 'permission-denied');

  return { allDenied, readCode, createCode, updateCode, deleteCode };
}

function formatCrudEvidence(res: {
  readCode: string;
  createCode: string;
  updateCode: string;
  deleteCode: string;
}): string {
  return `R=${res.readCode} | C=${res.createCode} | U=${res.updateCode} | D=${res.deleteCode}`;
}

export async function runSecurityAndSyncSuite(
  uid: string,
  email: string | null | undefined,
  onProgress?: (stage: string) => void,
): Promise<SecuritySyncSuiteReport> {
  const db = getFirebaseFirestore();
  const results: SecuritySyncTestRow[] = [];
  const tempDocRefs: DocumentReference[] = [];
  const tempMaintenanceIds: string[] = [];
  let conflictPolicyObserved = 'Não avaliada';

  const runToken = `h04_${Date.now().toString(36)}`;
  const otherVehicleId = `${runToken}_veh_b`;
  const otherTripId = `${runToken}_trip_b`;
  const otherDocId = `${runToken}_doc_b`;

  const pushSanitized = (row: SecuritySyncTestRow) => {
    results.push({
      ...row,
      scope: sanitizeText(row.scope, uid, email),
      expected: sanitizeText(row.expected, uid, email),
      evidence: sanitizeText(row.evidence, uid, email),
    });
  };

  try {
    // Pré-condição: veículo local autenticado da Conta A
    const vehicle = await obterVeiculoLocal(uid);
    const vehicleId = vehicle?.id ?? null;

    // =========================================================
    // CENÁRIO 1: ISOLAMENTO ENTRE CONTAS (PROVA NEGATIVA + POSITIVA)
    // =========================================================
    const negativeTargets: Array<{
      id: string;
      label: string;
      pathLabel: string;
      ref: DocumentReference;
    }> = [
      {
        id: 'S01a',
        label: '1a. Isolamento Conta B — Raiz users/{uidB}',
        pathLabel: 'users/[UID_CONTA_B]',
        ref: doc(db, 'users', ACCOUNT_B_UID),
      },
      {
        id: 'S01b',
        label: '1b. Isolamento Conta B — subcoleção vehicles',
        pathLabel: 'users/[UID_CONTA_B]/vehicles/{id}',
        ref: doc(db, 'users', ACCOUNT_B_UID, 'vehicles', otherVehicleId),
      },
      {
        id: 'S01c',
        label: '1c. Isolamento Conta B — subcoleção maintenance',
        pathLabel: 'users/[UID_CONTA_B]/vehicles/{v}/maintenance/{id}',
        ref: doc(db, 'users', ACCOUNT_B_UID, 'vehicles', otherVehicleId, 'maintenance', otherDocId),
      },
      {
        id: 'S01d',
        label: '1d. Isolamento Conta B — subcoleção refuels',
        pathLabel: 'users/[UID_CONTA_B]/vehicles/{v}/refuels/{id}',
        ref: doc(db, 'users', ACCOUNT_B_UID, 'vehicles', otherVehicleId, 'refuels', otherDocId),
      },
      {
        id: 'S01e',
        label: '1e. Isolamento Conta B — subcoleção trips',
        pathLabel: 'users/[UID_CONTA_B]/vehicles/{v}/trips/{id}',
        ref: doc(db, 'users', ACCOUNT_B_UID, 'vehicles', otherVehicleId, 'trips', otherTripId),
      },
      {
        id: 'S01f',
        label: '1f. Isolamento Conta B — subcoleção faults',
        pathLabel: 'users/[UID_CONTA_B]/vehicles/{v}/trips/{t}/faults/{id}',
        ref: doc(
          db,
          'users',
          ACCOUNT_B_UID,
          'vehicles',
          otherVehicleId,
          'trips',
          otherTripId,
          'faults',
          otherDocId,
        ),
      },
      {
        id: 'S01g',
        label: '1g. Isolamento Conta B — subcoleção telemetryChunks',
        pathLabel: 'users/[UID_CONTA_B]/vehicles/{v}/trips/{t}/telemetryChunks/{id}',
        ref: doc(
          db,
          'users',
          ACCOUNT_B_UID,
          'vehicles',
          otherVehicleId,
          'trips',
          otherTripId,
          'telemetryChunks',
          otherDocId,
        ),
      },
    ];

    for (let i = 0; i < negativeTargets.length; i++) {
      const target = negativeTargets[i];
      onProgress?.(`Cenário 1/5: Testando isolamento (${i + 1}/${negativeTargets.length})...`);
      const res = await testDeniedCrudOnRef(target.ref, ACCOUNT_B_UID);
      pushSanitized({
        id: target.id,
        scenario: target.label,
        scope: `${target.pathLabel} (R/C/U/D)`,
        expected: '4/4 permission-denied',
        evidence: formatCrudEvidence(res),
        passed: res.allDenied,
      });
    }

    // 1h: Tentativa de spoofing de ownerUid na própria árvore da Conta A
    onProgress?.('Cenário 1/5: Testando bloqueio de ownerUid divergente...');
    const spoofVehicleId = vehicleId ?? `${runToken}_veh_a`;
    const spoofRef = doc(
      db,
      'users',
      uid,
      'vehicles',
      spoofVehicleId,
      'maintenance',
      `${runToken}_spoof`,
    );
    tempDocRefs.push(spoofRef);
    let spoofCode = 'ALLOWED_UNEXPECTED';
    try {
      await setDoc(spoofRef, {
        ownerUid: ACCOUNT_B_UID,
        tipo: '[H04_SPOOF]',
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      spoofCode = extractErrorCode(err);
    }
    pushSanitized({
      id: 'S01h',
      scenario: '1h. Bloqueio de ownerUid divergente (Conta A -> ownerUid B)',
      scope: 'users/[UID_CONTA_A]/vehicles/{v}/maintenance/{id}',
      expected: 'create permission-denied',
      evidence: `C=${spoofCode}`,
      passed: spoofCode === 'permission-denied',
    });

    // 1i: Acesso legítimo da Conta A aos próprios dados (prova positiva)
    onProgress?.('Cenário 1/5: Validando acesso legítimo da Conta A...');
    const ownRootRef = doc(db, 'users', uid);
    const ownProbeRef = doc(
      db,
      'users',
      uid,
      'vehicles',
      spoofVehicleId,
      'maintenance',
      `${runToken}_probe_owner`,
    );
    tempDocRefs.push(ownProbeRef);
    let ownRootRead = 'OK';
    let ownCreate = 'OK';
    let ownRead = 'OK';
    let ownUpdate = 'OK';
    let ownDelete = 'OK';

    try {
      await getDocFromServer(ownRootRef);
    } catch (err) {
      ownRootRead = extractErrorCode(err);
    }
    try {
      await setDoc(ownProbeRef, {
        ownerUid: uid,
        tipo: '[H04_PROBE_OWNER]',
        custo: 1,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      ownCreate = extractErrorCode(err);
    }
    try {
      const snap = await getDocFromServer(ownProbeRef);
      if (!snap.exists()) ownRead = 'NOT_FOUND';
    } catch (err) {
      ownRead = extractErrorCode(err);
    }
    try {
      await updateDoc(ownProbeRef, {
        ownerUid: uid,
        custo: 2,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      ownUpdate = extractErrorCode(err);
    }
    try {
      await deleteDoc(ownProbeRef);
    } catch (err) {
      ownDelete = extractErrorCode(err);
    }

    const ownAllOk = [ownRootRead, ownCreate, ownRead, ownUpdate, ownDelete].every(
      (s) => s === 'OK',
    );
    pushSanitized({
      id: 'S01i',
      scenario: '1i. Acesso legítimo Conta A (prova positiva)',
      scope: 'users/[UID_CONTA_A] + subcoleção própria',
      expected: '5/5 OK (Root R + Sub C/R/U/D)',
      evidence: `RootR=${ownRootRead} | C=${ownCreate} | R=${ownRead} | U=${ownUpdate} | D=${ownDelete}`,
      passed: ownAllOk,
    });

    // Verifica se há veículo cadastrado para os cenários de sync SQLite <-> Firestore
    if (!vehicleId) {
      pushSanitized({
        id: 'S02-S05',
        scenario: 'Cenários 2 a 5 (Offline, Idempotência, deletedAt, Concorrência)',
        scope: 'SQLite sync_outbox + sync.ts',
        expected: 'Veículo local cadastrado para a conta',
        evidence: 'Nenhum veículo encontrado em veiculo_local para a Conta A.',
        passed: false,
      });

      const passedCount = results.filter((r) => r.passed).length;
      return {
        executedAt: new Date().toLocaleString('pt-BR'),
        results,
        passedCount,
        failedCount: results.length - passedCount,
        conflictPolicyObserved,
      };
    }

    const sqlite = await openDatabase();
    const maintCollectionRef = collection(db, 'users', uid, 'vehicles', vehicleId, 'maintenance');

    // =========================================================
    // CENÁRIO 2: CRIAÇÃO OFFLINE + RECONEXÃO (syncStatus 0 -> 1)
    // =========================================================
    onProgress?.('Cenário 2/5: Criando registro em modo offline e sincronizando...');
    const offlineMarker = `[H04_TEST_OFFLINE_${runToken}]`;
    let offlineId = '';

    await disableNetwork(db);
    let offlineCheckError = 'NETWORK_STILL_ON';
    try {
      await getDocFromServer(doc(db, 'users', uid));
    } catch (err) {
      offlineCheckError = extractErrorCode(err);
    }

    offlineId = await salvarManutencaoLocal(
      uid,
      vehicleId,
      offlineMarker,
      Date.now(),
      45000,
      199.9,
      55000,
    );
    tempMaintenanceIds.push(offlineId);
    const offlineDocRef = doc(maintCollectionRef, offlineId);
    tempDocRefs.push(offlineDocRef);

    const localBefore = await sqlite.getFirstAsync<{
      syncStatus: number;
      sincronizado: number;
    }>('SELECT syncStatus, sincronizado FROM manutencao_local WHERE ownerUid = ? AND id = ?', [
      uid,
      offlineId,
    ]);
    const outboxBefore = await sqlite.getFirstAsync<{
      id: string;
      operation: string;
    }>(
      "SELECT id, operation FROM sync_outbox WHERE ownerUid = ? AND entity = 'maintenance' AND entityId = ?",
      [uid, offlineId],
    );

    // Reconecta e sincroniza usando o synchronizeAccount real do sync.ts
    await enableNetwork(db);
    await synchronizeAccount(uid);

    const localAfter = await sqlite.getFirstAsync<{
      syncStatus: number;
      sincronizado: number;
    }>('SELECT syncStatus, sincronizado FROM manutencao_local WHERE ownerUid = ? AND id = ?', [
      uid,
      offlineId,
    ]);
    const outboxAfter = await sqlite.getFirstAsync<{ id: string }>(
      "SELECT id FROM sync_outbox WHERE ownerUid = ? AND entity = 'maintenance' AND entityId = ?",
      [uid, offlineId],
    );
    const remoteAfterSnap = await getDocFromServer(offlineDocRef);
    const remoteExists = remoteAfterSnap.exists() && remoteAfterSnap.data()?.tipo === offlineMarker;

    const s02Passed =
      offlineCheckError !== 'NETWORK_STILL_ON' &&
      localBefore?.syncStatus === 0 &&
      outboxBefore?.operation === 'upsert' &&
      localAfter?.syncStatus === 1 &&
      !outboxAfter &&
      remoteExists;

    pushSanitized({
      id: 'S02',
      scenario: '2. Criação offline + reconexão (sync_outbox)',
      scope: 'SQLite manutencao_local / sync_outbox -> Firestore',
      expected: 'Offline(syncStatus=0, outbox=1) -> Online(syncStatus=1, outbox=0, doc=1)',
      evidence: `OfflineNet=${offlineCheckError} | Antes: status=${localBefore?.syncStatus}, outbox=${outboxBefore ? 1 : 0} | Depois: status=${localAfter?.syncStatus}, outbox=${outboxAfter ? 1 : 0}, cloudExists=${remoteExists}`,
      passed: s02Passed,
    });

    // =========================================================
    // CENÁRIO 3: IDEMPOTÊNCIA (REENVIO REPETIDO SEM DUPLICATA)
    // =========================================================
    onProgress?.('Cenário 3/5: Testando idempotência (reenvios repetidos)...');
    for (let attempt = 1; attempt <= 2; attempt++) {
      await sqlite.runAsync(
        'UPDATE manutencao_local SET syncStatus = 0, sincronizado = 0 WHERE ownerUid = ? AND id = ?',
        [uid, offlineId],
      );
      await sqlite.runAsync(
        `INSERT INTO sync_outbox (id, ownerUid, entity, entityId, operation, createdAt)
         VALUES (?, ?, 'maintenance', ?, 'upsert', ?)
         ON CONFLICT(ownerUid, entity, entityId) DO UPDATE SET
           id = excluded.id, operation = excluded.operation, createdAt = excluded.createdAt, lastError = NULL`,
        [`${runToken}_idem_${attempt}`, uid, offlineId, Date.now()],
      );
      await synchronizeAccount(uid);
    }

    const dupQuery = query(maintCollectionRef, where('tipo', '==', offlineMarker));
    const dupSnap = await getDocsFromServer(dupQuery);
    const localCountRow = await sqlite.getFirstAsync<{ total: number; syncStatus: number }>(
      'SELECT COUNT(*) AS total, MAX(syncStatus) AS syncStatus FROM manutencao_local WHERE ownerUid = ? AND id = ?',
      [uid, offlineId],
    );

    const s03Passed =
      dupSnap.size === 1 &&
      dupSnap.docs[0]?.id === offlineId &&
      localCountRow?.total === 1 &&
      localCountRow?.syncStatus === 1;

    pushSanitized({
      id: 'S03',
      scenario: '3. Idempotência (3 envios do mesmo registro/ID)',
      scope: 'batch.set(..., { merge: true }) + UNIQUE(sync_outbox)',
      expected: 'Firestore docs=1 (mesmo ID) e SQLite rows=1',
      evidence: `Reenvios=3 | Firestore docs=${dupSnap.size} (sameId=${dupSnap.docs[0]?.id === offlineId}) | SQLite rows=${localCountRow?.total}, status=${localCountRow?.syncStatus}`,
      passed: s03Passed,
    });

    // =========================================================
    // CENÁRIO 4: EXCLUSÃO LÓGICA (deletedAt) + RE-SYNC
    // =========================================================
    onProgress?.('Cenário 4/5: Testando exclusão lógica (deletedAt) e re-sync...');
    await excluirManutencaoLocal(uid, offlineId);

    const localDelBefore = await sqlite.getFirstAsync<{
      deletedAt: number | null;
      syncStatus: number;
    }>('SELECT deletedAt, syncStatus FROM manutencao_local WHERE ownerUid = ? AND id = ?', [
      uid,
      offlineId,
    ]);

    await synchronizeAccount(uid);
    const remoteDelSnap = await getDocFromServer(offlineDocRef);
    const remoteDeletedAt = remoteDelSnap.exists() ? remoteDelSnap.data()?.deletedAt : null;

    // Executa uma segunda sincronização completa para comprovar que não ressuscita
    await synchronizeAccount(uid);
    const activeHistory = await obterHistoricoManutencao(uid, vehicleId);
    const reappearedInActiveList = activeHistory.some((item: any) => item.id === offlineId);
    const localDelAfterResync = await sqlite.getFirstAsync<{
      deletedAt: number | null;
      syncStatus: number;
    }>('SELECT deletedAt, syncStatus FROM manutencao_local WHERE ownerUid = ? AND id = ?', [
      uid,
      offlineId,
    ]);

    const s04Passed =
      typeof localDelBefore?.deletedAt === 'number' &&
      localDelBefore.syncStatus === 0 &&
      typeof remoteDeletedAt === 'number' &&
      remoteDeletedAt > 0 &&
      !reappearedInActiveList &&
      typeof localDelAfterResync?.deletedAt === 'number' &&
      localDelAfterResync.syncStatus === 1;

    pushSanitized({
      id: 'S04',
      scenario: '4. Exclusão lógica (deletedAt) sem ressurreição no pull',
      scope: 'excluirManutencaoLocal -> push -> re-sync pull',
      expected: 'deletedAt propagado no Firestore e ausente na lista ativa após re-sync',
      evidence: `LocalBefore(del=${Boolean(localDelBefore?.deletedAt)}, st=${localDelBefore?.syncStatus}) | CloudDeletedAt=${typeof remoteDeletedAt === 'number' ? 'SET' : String(remoteDeletedAt)} | Reapareceu=${reappearedInActiveList} | LocalAfter(st=${localDelAfterResync?.syncStatus})`,
      passed: s04Passed,
    });

    // =========================================================
    // CENÁRIO 5: EDIÇÃO CONCORRENTE (DOIS CLIENTES / updatedAt)
    // =========================================================
    onProgress?.('Cenário 5/5: Simulando edição concorrente de dois clientes...');
    const concMarkerBase = `[H04_TEST_CONC_${runToken}]`;
    const concurrentId = await salvarManutencaoLocal(
      uid,
      vehicleId,
      concMarkerBase,
      Date.now(),
      50000,
      100,
      null,
    );
    tempMaintenanceIds.push(concurrentId);
    const concurrentDocRef = doc(maintCollectionRef, concurrentId);
    tempDocRefs.push(concurrentDocRef);

    // Sincroniza estado inicial (custo = 100)
    await synchronizeAccount(uid);

    // 5a: Cliente B altera no Firestore com clientUpdatedAt mais recente enquanto Cliente A está limpo
    const tClientB1 = Date.now() + 10_000;
    await setDoc(
      concurrentDocRef,
      {
        id: concurrentId,
        ownerUid: uid,
        veiculoId: vehicleId,
        tipo: `${concMarkerBase}_B1`,
        dataRealizada: Date.now(),
        kmNaOcasiao: 50000,
        custo: 250,
        proximoKm: null,
        clientUpdatedAt: tClientB1,
        updatedAt: serverTimestamp(),
        deletedAt: null,
      },
      { merge: true },
    );

    await synchronizeAccount(uid);
    const localAfter5a = await sqlite.getFirstAsync<{ custo: number; tipo: string }>(
      'SELECT custo, tipo FROM manutencao_local WHERE ownerUid = ? AND id = ?',
      [uid, concurrentId],
    );
    const s05aPassed = localAfter5a?.custo === 250;

    pushSanitized({
      id: 'S05a',
      scenario: '5a. Concorrência (Cliente B edita no Firestore, Cliente A limpo)',
      scope: 'pullAccountData -> applyRemoteSyncItem',
      expected: 'Cliente A recebe edição mais recente do Cliente B (custo=250)',
      evidence: `Inicial=100 | ClienteB=250 (t+10s) | SQLite apos sync=${localAfter5a?.custo ?? 'null'}`,
      passed: s05aPassed,
    });

    // 5b: Conflito simultâneo real:
    // Cliente B grava custo=300 com clientUpdatedAt = t+60s (mais novo) no Firestore;
    // Cliente A edita offline custo=180 com updatedAt = t (mais antigo) na sync_outbox;
    // Ao reconectar e rodar synchronizeAccount(), medimos qual lado prevalece e documentamos a política real.
    const tClientB2 = Date.now() + 60_000;
    await setDoc(
      concurrentDocRef,
      {
        id: concurrentId,
        ownerUid: uid,
        veiculoId: vehicleId,
        tipo: `${concMarkerBase}_B2`,
        dataRealizada: Date.now(),
        kmNaOcasiao: 50000,
        custo: 300,
        proximoKm: null,
        clientUpdatedAt: tClientB2,
        updatedAt: serverTimestamp(),
        deletedAt: null,
      },
      { merge: true },
    );

    await disableNetwork(db);
    await atualizarManutencaoLocal(
      uid,
      concurrentId,
      `${concMarkerBase}_A2`,
      Date.now(),
      50000,
      180,
      null,
    );
    const localPendingA = await sqlite.getFirstAsync<{ updatedAt: number; custo: number }>(
      'SELECT updatedAt, custo FROM manutencao_local WHERE ownerUid = ? AND id = ?',
      [uid, concurrentId],
    );
    await enableNetwork(db);

    await synchronizeAccount(uid);

    const finalCloudSnap = await getDocFromServer(concurrentDocRef);
    const finalCloudCusto = Number(finalCloudSnap.data()?.custo ?? -1);
    const finalLocalRow = await sqlite.getFirstAsync<{ custo: number; syncStatus: number }>(
      'SELECT custo, syncStatus FROM manutencao_local WHERE ownerUid = ? AND id = ?',
      [uid, concurrentId],
    );
    const finalLocalCusto = Number(finalLocalRow?.custo ?? -1);
    const converged = finalCloudCusto === finalLocalCusto && finalLocalRow?.syncStatus === 1;

    if (converged && finalCloudCusto === 180) {
      conflictPolicyObserved =
        'Push-first / Sobrescrita na chegada ao servidor (batch.set merge:true sem comparar clientUpdatedAt; outbox local prevalece sobre remoto mais novo)';
    } else if (converged && finalCloudCusto === 300) {
      conflictPolicyObserved =
        'Last-Write-Wins por clientUpdatedAt (registro com timestamp mais recente prevalece)';
    } else {
      conflictPolicyObserved = `Divergente (Cloud=${finalCloudCusto}, Local=${finalLocalCusto})`;
    }

    pushSanitized({
      id: 'S05b',
      scenario: '5b. Concorrência simultânea (2 clientes com updatedAt distintos)',
      scope: 'Outbox local (A: custo=180, t) vs Cloud (B: custo=300, t+60s)',
      expected: 'Convergência determinística + política de conflito identificada',
      evidence: `A(t=${localPendingA?.updatedAt ?? 0}, custo=180) vs B(t+60s, custo=300) -> Vencedor: Cloud=${finalCloudCusto}, Local=${finalLocalCusto} | Politica: ${conflictPolicyObserved}`,
      passed: converged && (finalCloudCusto === 180 || finalCloudCusto === 300),
    });
  } finally {
    // Garante que a rede do Firestore sempre volta ativa e limpa todos os dados temporários de teste
    onProgress?.('Limpando registros temporários de teste...');
    await enableNetwork(db).catch(() => {});

    for (const ref of tempDocRefs) {
      await deleteDoc(ref).catch(() => {});
    }

    if (tempMaintenanceIds.length > 0) {
      try {
        const sqlite = await openDatabase();
        for (const id of tempMaintenanceIds) {
          await sqlite.runAsync(
            "DELETE FROM sync_outbox WHERE ownerUid = ? AND entity = 'maintenance' AND entityId = ?",
            [uid, id],
          );
          await sqlite.runAsync(
            'DELETE FROM manutencao_local WHERE ownerUid = ? AND id = ?',
            [uid, id],
          );
        }
      } catch {
        // Limpeza best-effort
      }
    }
  }

  const passedCount = results.filter((r) => r.passed).length;
  return {
    executedAt: new Date().toLocaleString('pt-BR'),
    results,
    passedCount,
    failedCount: results.length - passedCount,
    conflictPolicyObserved,
  };
}

function escapeCsv(value: string): string {
  const safe = value.replace(/"/g, '""');
  return `"${safe}"`;
}

export function buildSecuritySyncTxtReport(
  report: SecuritySyncSuiteReport,
  appBuildLabel: string,
): string {
  const env = getDeviceEnvironmentInfo();
  const header = [
    '=== HEALTHCAR - BATERIA DE TESTES SEGURANCA E SYNC (H04) ===',
    `Versao/Build: ${appBuildLabel}`,
    `Dispositivo:  ${env.deviceModel}`,
    `Sistema:      ${env.androidVersion}`,
    `Executado em: ${report.executedAt}`,
    `Resultado:    ${report.passedCount}/${report.results.length} PASS (${report.failedCount} FAIL)`,
    'Sanitizacao:  UIDs e e-mails reais ocultados ([UID_CONTA_A], [UID_CONTA_B], [EMAIL_OCULTO])',
    `Politica Conflito (Cenario 5): ${report.conflictPolicyObserved}`,
    '----------------------------------------------------------------',
  ];

  const body = report.results.map(
    (r) =>
      `[${r.passed ? 'PASS' : 'FAIL'}] ${r.id} - ${r.scenario}\n` +
      `  Escopo:    ${r.scope}\n` +
      `  Esperado:  ${r.expected}\n` +
      `  Evidencia: ${r.evidence}`,
  );

  return [...header, ...body].join('\n');
}

export function buildSecuritySyncCsvReport(
  report: SecuritySyncSuiteReport,
  appBuildLabel: string,
): string {
  const env = getDeviceEnvironmentInfo();
  const meta = [
    `# HealthCar H04 Security & Sync Report | ${appBuildLabel} | ${env.deviceModel} | ${report.executedAt} | ${report.passedCount}/${report.results.length} PASS | Sanitizado`,
    'ID,Cenario,Escopo,Esperado,Evidencia,Status',
  ];

  const rows = report.results.map((r) =>
    [
      escapeCsv(r.id),
      escapeCsv(r.scenario),
      escapeCsv(r.scope),
      escapeCsv(r.expected),
      escapeCsv(r.evidence),
      escapeCsv(r.passed ? 'PASS' : 'FAIL'),
    ].join(','),
  );

  return [...meta, ...rows].join('\n');
}
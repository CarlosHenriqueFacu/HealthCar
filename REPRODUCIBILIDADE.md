# Pacote de Reprodutibilidade — HealthCar TCC (Achado H05)

## Identificação da Build Avaliada

| Campo | Valor Auditado |
| :--- | :--- |
| **Aplicativo** | HealthCar (`slug: HealthCar_TCC`) |
| **Pacote Android (`applicationId`)** | `com.anonymous.HealthCar_TCC` |
| **Versão do Aplicativo (`version` / `versionName`)** | `1.0.0` |
| **Código de Build Android (`versionCode`)** | `1` (`android/app/build.gradle`; `appVersionSource: "remote"` no `eas.json`) |
| **Commit Git (Hash Completo)** | `<PREENCHER_COM_git_rev-parse_HEAD>` |
| **Data/Hora do Commit** | `<PREENCHER_COM_git_log_-1>` |
| **Branch** | `main` |
| **Projeto Firebase** | `healthcar-e7526` |

---

## 1. Auditoria Exata de Versões e Dependências

Valores verificados diretamente em `package.json`, `app.json`, `eas.json` e `android/app/build.gradle`:

### 1.1 Stack Principal e SDKs

| Componente | Versão Exata | Fonte no Repositório |
| :--- | :--- | :--- |
| **Expo SDK** | `~57.0.4` (**SDK 57 confirmado**) | `package.json` (`expo`) |
| **React** | `19.2.3` | `package.json` (`react`) |
| **React Native** | `0.86.0` | `package.json` (`react-native`) |
| **TypeScript** | `~6.0.3` | `package.json` (`devDependencies.typescript`) |
| **Kotlin (Android)** | `2.1.20` | `app.json` (`expo-build-properties`) |
| **Nova Arquitetura RN** | `false` (`newArchEnabled: false`) | `app.json` (`expo-build-properties`) |
| **EAS CLI mínimo** | `>= 14.2.0` | `eas.json` (`cli.version`) |
| **`minSdkVersion`** | `rootProject.ext.minSdkVersion` (`<PREENCHER_DE_android/build.gradle>`) | `android/app/build.gradle` / `android/build.gradle` |
| **`compileSdkVersion`** | `rootProject.ext.compileSdkVersion` (`<PREENCHER_DE_android/build.gradle>`) | `android/app/build.gradle` / `android/build.gradle` |
| **`targetSdkVersion`** | `rootProject.ext.targetSdkVersion` (`<PREENCHER_DE_android/build.gradle>`) | `android/app/build.gradle` / `android/build.gradle` |
| **Motor JS** | Hermes (`hermesEnabled`) | `android/app/build.gradle` |

### 1.2 Dependências Principais (`package.json`)

| Pacote | Versão | Papel na Arquitetura |
| :--- | :--- | :--- |
| `expo-router` | `~57.0.4` | Navegação baseada em rotas e abas (`src/app/`) |
| `expo-sqlite` | `~57.0.4` | Persistência local offline-first (`healthcar.db`, `sync_outbox`) |
| `firebase` | `^12.0.0` | Firebase Authentication e Cloud Firestore |
| `react-native-bluetooth-classic` | `^1.73.0-rc.17` | Descoberta de dispositivos pareados e suporte Bluetooth Classic |
| `expo-device` | `~57.0.0` | Coleta de modelo do aparelho e versão do Android nos relatórios H01/H03/H04 |
| `expo-notifications` | `~57.0.21` | Alertas locais de temperatura, bateria, DTC e manutenção |
| `expo-constants` | `~57.0.3` | Leitura de versão/build no cabeçalho dos relatórios |
| `expo-build-properties` | `~57.0.22` | Fixação de `kotlinVersion: "2.1.20"` e `newArchEnabled: false` |
| `@react-native-async-storage/async-storage` | `2.2.0` | Persistência de sessão Auth, preferências e histórico H03 |
| `react-native-reanimated` | `4.5.0` | Animações da interface e do velocímetro |
| `react-native-svg` | `15.15.4` | Gráficos e medidores vetoriais |

---

## 2. Configuração Sanitizada e Variáveis de Ambiente

### 2.1 Auditoria de Segredos no Repositório

* **`.env.example`**: contém exclusivamente as chaves de configuração sem valores preenchidos.
* **Ausência de chaves privadas**: nenhum arquivo versionado contém chaves privadas de servidor (Service Account JSON do Firebase Admin SDK), segredos de API privada ou keystore de assinatura de produção.
* **Arquivos de configuração cliente Firebase**: `src/services/firebase.ts` (fallbacks) e `android/app/google-services.json` contêm apenas identificadores públicos do aplicativo cliente Firebase Web/Android (`apiKey`, `authDomain`, `projectId`, `appId`). Conforme documentação oficial do Firebase, esses valores não são segredos de autorização; o isolamento de dados é imposto no servidor por `firestore.rules` + Firebase Authentication (comprovado nos testes negativos do achado H04).
* **Assinatura Android**: `android/app/debug.keystore` é a chave padrão pública de depuração do Android (`androiddebugkey`), utilizada apenas para builds de teste/preview.
* **Sanitização dos relatórios exportados**: a bateria H04 substitui automaticamente o UID e o e-mail reais da conta autenticada por `[UID_CONTA_A]`, `[UID_CONTA_B]` e `[EMAIL_OCULTO]` antes de exibir ou exportar TXT/CSV.

### 2.2 Variáveis de Ambiente Necessárias (`.env`)

Crie um arquivo `.env` na raiz (não versionado) a partir de `.env.example`:

```env
EXPO_PUBLIC_FIREBASE_API_KEY=<sua_api_key_web_firebase>
EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN=<seu_projeto>.firebaseapp.com
EXPO_PUBLIC_FIREBASE_PROJECT_ID=<seu_project_id>
EXPO_PUBLIC_FIREBASE_APP_ID=<seu_app_id_web>
```

---

## 3. Mapeamento de Requisitos × Implementação (Build v1.0.0)

### 3.1 Implementado e Validado na Build v1.0.0

* **Camada Nativa OBD-II Android (`OBDBluetoothModule.java` e `OBDBluetoothService.java`)**: conexão RFCOMM SPP (UUID `00001101-0000-1000-8000-00805F9B34FB`), Foreground Service com WakeLock para monitoramento contínuo, medição monotônica de comandos (`sendCommandTimed` com `SystemClock.elapsedRealtime()`) e buffer em lote no SQLite.
* **Decodificação de Códigos de Falha OBD-II Modo 03 (H01)**: parser completo em `src/utils/dtcParser.ts` compatível com CAN single-frame, CAN multi-frame ISO-TP (`7E8` e `0:/1:`), respostas legadas, preservação de `P0055` sob padding `0x55`/`0x00`, `NO DATA` e `TIMEOUT`; dicionário sincronizado de **41 códigos** (27 P, 6 C, 4 B, 4 U) entre TypeScript e Java.
* **Instrumentação de Latência e Taxa de Falha por PID (H03)**: `src/utils/obdTelemetryMetrics.ts` com relógio monotônico (`performance.now()` + `SystemClock.elapsedRealtime()`), isolando a latência real comando-tela dos ciclos de polling de `1,2 s` (Painel Tempo Real) e `5 s` (Início), com cálculo de `N`, mínimo, mediana, `p95`, máximo e taxa de falha (%).
* **Coerência do Escore e Faixas SAE J2012 (H06)**: `src/app/(tabs)/scanner.tsx` exibe o escore (`Math.max(0, 100 - faults.length * 13)`) apenas em leituras `OK` (oculto em erro, timeout ou `NO DATA`), com aviso de escopo informativo e sinalização explícita para todas as faixas de fabricante SAE J2012 (`P1xxx`, `P3000–P33FF`, `C1/C2`, `B1/B2`, `U1/U2`).
* **Persistência Offline-First e Sincronização (`database.ts`, `sync.ts`, `firestore.rules`)**: SQLite local (`veiculo_local`, `sessao_local`, `leitura_local`, `dtc_local`, `manutencao_local`, `abastecimento_local`, `perfil_local`, `sync_outbox`), isolamento estrito por `request.auth.uid == userId` e `ownerUid == userId`, idempotência por ID determinístico (`merge: true`) e exclusão lógica (`deletedAt`).
* **Painel Administrativo Oculto (7 toques)**: acesso às 3 baterias de validação ao vivo (**H01**, **H03** e **H04**) com exportação TXT/CSV sanitizada.
* **Gestão Veicular e Internacionalização**: autenticação por e-mail/senha, cadastro de veículo, odômetro virtual calibrável, manutenção preventiva, abastecimentos, relatórios gráficos, tema claro/escuro e idiomas PT-BR/EN-US.

### 3.2 Fora do Escopo da Build v1.0.0 Avaliada

* **Backend Node.js/Express**: não utilizado pela build avaliada; a persistência em nuvem e o controle de acesso operam diretamente sobre Firebase Authentication + Cloud Firestore + `firestore.rules`.
* **Limpeza de memória de falhas da ECU (OBD-II Modo 04)**: bloqueada intencionalmente na interface de usuário final por medida de segurança veicular (restrita a avaliação mecânica).
* **Anexo de fotos/PDF de recibos de manutenção**: botão exibido como aviso informativo de etapa futura; sem upload em Firebase Storage na v1.0.0.
* **Plataforma iOS**: não compilada nem validada em hardware (adaptadores ELM327 Bluetooth Classic SPP não são suportados nativamente sem MFi/BLE no iOS).
* **Resolução de conflito por timestamp no servidor (LWW estrito)**: a política implementada na v1.0.0 é documentada empiricamente pelo Cenário 5b do H04 (*push-first* com `batch.set(..., { merge: true })` para pendências locais na `sync_outbox` e atualização pelo remoto quando o cliente local está limpo).

---

## 4. Roteiro de Reprodução

### 4.1 Pré-requisitos e Verificação Estática

1. Instalar Node.js LTS, Git e EAS CLI (`npm install -g eas-cli`).
2. Na raiz do repositório, instalar dependências e validar a tipagem:
   ```bash
   npm install
   npx tsc --noEmit
   ```
3. Configurar o `.env` local (seção 2.2) e confirmar que `firestore.rules` está publicado no projeto Firebase (`firebase deploy --only firestore:rules` ou aba **Firestore Database → Regras** no Firebase Console).

### 4.2 Compilação do APK via EAS Build

O perfil `preview` em `eas.json` gera diretamente o instalável `.apk` Android (incluindo os módulos nativos Java):

```bash
eas login
eas build --profile preview --platform android
```

Alternativamente, para build local via Gradle (com Android SDK instalado):

```bash
cd android
./gradlew assembleRelease
```

Instalar o APK gerado em um dispositivo Android com Bluetooth Classic habilitado e conceder permissões de Bluetooth, Localização e Notificações.

### 4.3 Ativação do Modo Administrador (7 Toques)

1. Abrir o HealthCar autenticado com uma conta válida e um veículo cadastrado.
2. Na tela **Início**, tocar **7 vezes consecutivas** no cabeçalho **HealthCar** (intervalo máximo de 1,5 s entre toques).
3. A notificação *"Modo Desenvolvedor: Ativado"* confirma o desbloqueio. As ferramentas passam a aparecer em dois locais:
   * No final da tela **Início** (abaixo do painel **Raio-X do Sistema**);
   * No final da tela **Configurações** (ícone de engrenagem no canto superior direito).

### 4.4 Execução das Baterias de Validação (H01, H03 e H04)

| Bateria | Pré-condição | Como Executar | Resultado Esperado |
| :--- | :--- | :--- | :--- |
| **H01 — Bateria de Testes DTC** | Nenhuma (executa offline sobre `parseDtcResponse()`) | Abrir **Bateria de Testes DTC (Simulador)** | `12 / 12 PASS` cobrindo CAN, multi-frame, `P0055` c/ padding, `NO DATA`, `TIMEOUT` e faixas de fabricante |
| **H03 — Latência e PIDs** | Adaptador ELM327 no veículo (ou simulador OBD-II Bluetooth) | 1) Abrir **Relatório de Latência e PIDs (H03)** e tocar na **lixeira** para zerar (`N=0`).<br>2) Conectar ao OBD-II, navegar em **Início** (ciclo 5 s), **Painel em Tempo Real** (~1 min, ciclo 1,2 s) e **Scanner** (Modo 03).<br>3) Reabrir o modal H03. | Tabela preenchida por PID (`010C`, `010D`, `0105`, `012F`, `0131`, `ATRV`, `03`) com `N`, Mín, Mediana, `p95`, Máx e Falha % |
| **H04 — Segurança e Sync** | Conta autenticada com veículo local + acesso à internet | Abrir **Segurança e Sync (H04)** e tocar em **Executar Bateria Segurança e Sync (H04)** | `14 / 14 PASS` (28 bloqueios `permission-denied` em Conta B, bloqueio de `ownerUid` divergente, 5/5 OK na Conta A, offline `0→1`, idempotência, `deletedAt` e concorrência) |

### 4.5 Localização dos Arquivos TXT/CSV Exportados

* Os relatórios não são gravados em pasta pública fixa do aparelho; cada modal disponibiliza os botões **Compartilhar TXT**, **Compartilhar CSV** (via API nativa `Share` do Android) e **Ver Texto Copiável (TXT/CSV)**.
* **Recomendação operacional**: ao exportar o CSV do H03 (que pode superar 500 linhas), enviar via **E-mail**, **Google Drive** ou **Bloco de Notas** em vez de mensageiros que truncam textos longos.
* **Persistência local do log H03**: armazenado em `AsyncStorage` na chave `@healthcar_h03_latency_logs` (limite circular de 2.000 amostras), limpável pelo ícone de lixeira no modal.

### 4.6 Fórmulas de Recálculo Auditável (a partir do CSV H03)

O CSV exportado pelo H03 contém o cabeçalho:
`sessionId,deviceModel,androidVersion,pid,tStart,tEnd,latencyMs,status,isReconnect`

A partir dessas colunas, qualquer avaliador pode recalcular independentemente (em Excel, Python ou R):

* **Latência de cada amostra (ms):** $\text{latencyMs} = t_{\text{End}} - t_{\text{Start}}$ (relógio monotônico, sem intervalos de polling).
* **Taxa de falha por PID ou geral (%):**
  $$\text{Falha (\%)} = \frac{N_{\text{total}} - N_{\text{ok}}}{N_{\text{total}}} \times 100$$
  onde $N_{\text{ok}}$ conta linhas com `status == "ok"` e falhas somam `no_data`, `timeout` e `error`.
* **Taxa de sucesso operacional (excluindo handshake inicial):** filtrar `isReconnect == false` e calcular $\frac{N_{\text{ok}}}{N_{\text{total}}} \times 100$.
* **Taxa de sucesso de conexão/inicialização:** filtrar `isReconnect == true` e avaliar a proporção de `status == "ok"` nos comandos de handshake (`ATZ`, `ATE0`, `ATSP0`, `0100`).
* **Mínimo, Mediana, p95 e Máximo (ms):** ordenar em ordem crescente os valores `latencyMs` das linhas com `status == "ok"` ($n = N_{\text{ok}}$):
  * $\text{Mín} = x_{(1)}$ e $\text{Máx} = x_{(n)}$;
  * $\text{Mediana}$: elemento central $x_{(\lceil n/2 \rceil)}$ (se $n$ ímpar) ou média de $x_{(n/2)}$ e $x_{(n/2 + 1)}$ (se $n$ par);
  * $\text{p95}$: método do menor índice inteiro (*nearest-rank*), $x_{(\lceil 0{,}95 \cdot n \rceil)}$ (exatamente como implementado em `computeStatsForGroup` em `src/utils/obdTelemetryMetrics.ts`).
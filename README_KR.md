[English](README.md) | [한국어 (Korean)](README_KR.md)

# HtmlXL

> **Build software. Ship one HTML.**
> **Your software. Your data. One file.**

**1004XL**에서 만든, 선택적 포터블 SQLite 영속성 · 정적 HTTPS 호스팅 · Cloudflare D1 원격 저장 · 무의존 Web Crypto 클라이언트 암호화를 지원하는 **단일 독립 실행 HTML 애플리케이션(Self-Contained HTML App)** 구축용 모듈형 · AI-Agent-First 프레임워크입니다.

> **릴리스 안내 (`v0.2.0`):** 정적 호스팅(`https`), Cloudflare D1 어댑터(`d1`), 클라이언트 Web Crypto 암호화(`protect`) 모듈(`--with sqlite protect`, `--with https`, `--with https d1`, `--with https protect d1`)과 `mountProtectGate` · `mountProtectSettings` Headless System UI가 추가되었습니다. Primary 검증 환경은 Windows 데스크톱 Chrome 및 Edge (`file://` 오프라인 + 로컬 HTTP)이며, 현재 플랫폼 지원 등급과 보안 경계는 [지원 플랫폼 및 제한사항](docs/LIMITATIONS.md)을 참고하세요.

---

## 목차

- [핵심 원칙](#핵심-원칙)
- [사전 요구사항](#사전-요구사항)
- [빠른 시작 (Quick Start)](#빠른-시작-quick-start)
- [CLI 사용법](#cli-사용법)
- [생성 프로젝트 구조 및 스크립트](#생성-프로젝트-구조-및-스크립트)
- [설정 (`htmlxl.config.js`)](#설정-htmlxlconfigjs)
- [애플리케이션 개발 가이드](#애플리케이션-개발-가이드)
  - [Core 생명주기 (`stateless` / `stateful`)](#core-생명주기-stateless--stateful)
  - [SQLite 데이터베이스 (`HtmlXL.db`)](#sqlite-데이터베이스-htmlxldb)
  - [영속성 · Self-Save · 백업 · 복구 (`HtmlXL.storage`)](#영속성--self-save--백업--복구-htmlxlstorage)
  - [스키마 마이그레이션 (`src/database/migrations/`)](#스키마-마이그레이션-srcdatabasemigrations)
  - [정적 HTTPS 호스팅 (`HtmlXL.https`)](#정적-https-호스팅-htmlxlhttps)
  - [Cloudflare D1 어댑터 (`HtmlXL.d1`)](#cloudflare-d1-어댑터-htmlxld1)
  - [클라이언트 암호화 (`HtmlXL.protect`)](#클라이언트-암호화-htmlxlprotect)
- [Headless System UI (`htmlxl/system-ui`)](#headless-system-ui-htmlxlsystem-ui)
- [저장 상태의 정확한 구분 (Save Status Honesty)](#저장-상태의-정확한-구분-save-status-honesty)
- [보안 모델 (Security Model)](#보안-모델-security-model)
- [오프라인 `file://` 실행 검증](#오프라인-file-실행-검증)
- [패키지 공개 경로 (Subpath Exports)](#패키지-공개-경로-subpath-exports)
- [참조 쇼케이스 예제](#참조-쇼케이스-예제)
- [지원 플랫폼 및 제한사항](#지원-플랫폼-및-제한사항)
- [상세 문서 (영문)](#상세-문서-영문)
- [라이선스 및 제3자 고지](#라이선스-및-제3자-고지)

---

## 핵심 원칙

- **단일 HTML 산출물:** Vite가 ESM JavaScript, CSS, 이미지/SVG, 그리고 선택적 SQLite Dedicated Worker + 인라인 WASM까지 모두 하나의 `.html` 파일(`dist/<App>.html`, `--with https` 시 `dist/index.html`)로 조립합니다. 외부 JS 청크나 CDN 요청이 전혀 남지 않습니다.
- **명시적 프로파일 및 모듈 조합 검증:** `stateless` 빌드는 Core만 포함하며 미선택 모듈 코드는 0바이트입니다. `--with sqlite`, `--with https`, `--with d1`, `--with protect`를 명시적으로 선택할 수 있으며 `https` ↔ `sqlite` 상호 배제와 `protect` 저장소 백엔드(`sqlite` 또는 `d1`) 의존성을 프레임워크 차원에서 강제합니다.
- **기본 오프라인(Offline-by-default):** 기본값 `network.enabled: false`가 적용되며, 모든 인라인 실행 스크립트와 스타일에 SHA-256 CSP 해시를 자동 계산해 엄격히 제한합니다.
- **사용자 소유 포터블 · 선택적 암호화 데이터:** Stateful 앱은 불변 초기 HTML 원본에 SQLite 바이너리만 합성해 저장(**Self-Save**)합니다. `--with protect`를 추가하면 외부 라이브러리 없는 Web Crypto(`PBKDF2-SHA-256` 600,000회 + `AES-256-GCM`)로 로컬 SQLite 3계층 암호화 또는 Cloudflare D1 Zero-Knowledge E2EE를 적용할 수 있습니다.
- **순수 웹 표준 & AI-Agent-First:** ESM JavaScript, HTML5, 네이티브 DOM, Pure CSS, Vite, ESLint만 사용합니다(프론트엔드/CSS 프레임워크, ORM, 필수 백엔드 없음). 생성 앱의 `AGENTS.md`, 패키지 내 `docs/AGENTS.md`, `llms.txt` 계약을 기본 제공합니다.

---

## 사전 요구사항

- **Node.js `>= 24.0.0`** (ESM)
- **npm**
- 독립 `file://` 실행 검증을 위한 데스크톱 **Google Chrome** 또는 **Microsoft Edge** (Primary 지원)

---

## 빠른 시작 (Quick Start)

```bash
# 1a. Stateless 앱 생성 (SQLite / Worker / WASM 미포함)
npx htmlxl create my-calculator

# 1b. SQLite Dedicated Worker가 포함된 Stateful 앱 생성
npx htmlxl create my-notes --with sqlite

# 1c. 클라이언트 암호화가 적용된 오프라인 SQLite 앱 생성 (PBKDF2 + AES-256-GCM)
npx htmlxl create my-vault --with sqlite protect

# 1d. 정적 HTTPS 호스팅용 단일 파일 웹 앱 생성 (dist/index.html 출력)
npx htmlxl create my-site --with https

# 1e. 정적 HTTPS + Cloudflare D1 (선택적 Zero-Knowledge E2EE) 앱 생성
npx htmlxl create my-cloud-app --with https d1
npx htmlxl create my-cloud-vault --with https protect d1

cd my-notes
npm install
npm run dev       # 로컬 Vite 개발 서버 (127.0.0.1)
npm run build     # dist/ 폴더에 단일 독립 HTML 파일 생성
npm run validate  # 단일 파일 규약 및 CSP 해시 정적 검증
```

빌드 후 `dist/<App>.html` 파일을 깨끗한 폴더로 복사한 뒤 네트워크를 끄고 Chrome 또는 Edge에서 `file://` 경로로 직접 열어 확인하세요. `npm run preview`(HTTP)는 단순 확인용이며 실제 `file://` 검증을 대체하지 않습니다.

---

## CLI 사용법

```text
npx htmlxl create [name] [--with <module> ...] [--template <name>]
npx htmlxl validate [dist-dir-or-html-file]
npx htmlxl --help
npx htmlxl --version
```

### 옵션 및 규칙
- `[name]`: 생성할 프로젝트 폴더명(반드시 `--` 옵션 **앞**에 위치). 대화형 터미널에서 생략하면 이름을 물어보며, 비대화형 환경에서 생략 시 0이 아닌 종료 코드로 실패합니다. 비어 있지 않은 기존 폴더는 절대 덮어쓰지 않습니다.
- `--with <module ...>`: 공백으로 구분해 여러 공식 모듈 선택 가능(다음 `--` 옵션 전까지 인식, 중복 자동 제거, `D1`은 `d1`으로 정규화).
  - `v0.2.0` 구현 모듈:
    - `sqlite`: `profile: 'stateful'` 설정 및 `src/database/schema.sql`, `src/database/migrations/` 스캐폴딩(Dedicated Worker SQLite + Self-Save).
    - `https`: 단일 정적 호스팅(`dist/index.html`), referrer/SEO 메타, `HtmlXL.https`, Mixed Content 차단. **`sqlite`와 동시 사용 금지**(`MODULE_CONFLICT`).
    - `d1`: 허용된 HTTPS origin으로 사용자 소유 Cloudflare Worker와 통신하는 액션 기반 RPC 어댑터(`HtmlXL.d1`, API 토큰 내장 금지).
    - `protect`: 무의존 Web Crypto 암호화(`HtmlXL.protect`, `PBKDF2-SHA-256` 60만 회 + KEK/DEK + `AES-256-GCM`). **`sqlite` 또는 `d1` 중 하나 이상 필수**(`MODULE_DEPENDENCY_MISSING`).
  - 후속 예정 모듈(`document`, `router`)은 미포함이며, 요청 시 가짜 성공 없이 명시적 오류로 중단됩니다(`sqlite` 없이 `document`만 지정 시 R04 안내 문구 출력).
- `--template <name>`: 시작 보일러플레이트 선택(기본값: `base`).
- `validate [target]`: `dist` 디렉터리(기본값 `dist`) 또는 지정한 `.html` 파일을 검사하여 단일 HTML 여부, `#htmlxl-manifest`, `#htmlxl-database`, `#htmlxl-licenses`, CSP 스크립트/스타일 해시, Mixed Content(`https`), 암호화 봉투 무결성(`protect`), 금지된 외부 리소스를 검증합니다.

### 모듈 조합 호환표

| CLI 명령 | 프로파일 | 허용 여부 | 설명 |
|---|---|---|---|
| `npx htmlxl create app` | `stateless` | 가능 | Core 전용 (SQLite / Worker / WASM / protect / d1 0바이트) |
| `npx htmlxl create app --with sqlite` | `stateful` | 가능 | 로컬 오프라인 SQLite Worker + Self-Save (`dist/<App>.html`) |
| `npx htmlxl create app --with sqlite protect` | `stateful` | 가능 | 로컬 SQLite 3계층 암호화 + 선택적 빌드 시 `seed.sql` 암호화 |
| `npx htmlxl create app --with https` | `stateless` | 가능 | 정적 호스팅(`dist/index.html`), referrer/SEO 메타, Mixed Content 차단 |
| `npx htmlxl create app --with https d1` | `stateless` | 가능 | 정적 호스팅 + Cloudflare Worker D1 RPC 어댑터 |
| `npx htmlxl create app --with https protect d1` | `stateless` | 가능 | 정적 호스팅 + Cloudflare D1 + Zero-Knowledge E2EE |
| `npx htmlxl create app --with https sqlite` | — | **차단** | `MODULE_CONFLICT`: 정적 서버는 호스팅된 HTML을 Self-Save로 덮어쓸 수 없음 |
| `npx htmlxl create app --with protect` | — | **차단** | `MODULE_DEPENDENCY_MISSING`: `protect`는 `sqlite` 또는 `d1` 필수 |

---

## 생성 프로젝트 구조 및 스크립트

```text
my-app/
├── AGENTS.md                   # AI 에이전트가 directions/ 및 node_modules/htmlxl/docs/AGENTS.md를 읽도록 안내
├── README.md                   # 빌드 및 file:// 검증 안내
├── package.json                # 정확한 버전으로 고정된 htmlxl, vite, eslint devDependencies
├── vite.config.js              # 'htmlxl/vite'의 htmlxl(config) 플러그인 등록
├── eslint.config.js            # HtmlXL 전역 읽기 전용(readonly) 설정 포함 ESLint 규칙
├── htmlxl.config.js            # 앱 ID/이름, 프로파일, 출력 파일명, DB/영속성/네트워크 정책
├── .gitignore                  # node_modules/, dist/ 제외
├── index.html                  # <main id="app"> 및 /src/main.js 진입점
├── directions/                 # 사용자 제품 설계 문서 보관 (dev 서버는 /directions/를 403 차단, 빌드 미포함)
├── src/
│   ├── main.js                 # 'virtual:htmlxl/app' import 및 await HtmlXL.start() 호출
│   ├── styles/main.css         # 앱 CSS (빌드 시 인라인 내장)
│   ├── d1/                     # --with d1 사용 시 생성
│   │   └── transport.js        # Worker RPC 전송 헬퍼 스캐폴드
│   └── database/               # --with sqlite 사용 시 생성 (--with d1은 참고용 schema.sql 생성)
│       ├── schema.sql          # 최신 SQLite / D1 스키마
│       ├── seed.sql            # 선택: 초기 시드 SQL (--with sqlite protect 시 빌드에서 실행·암호화)
│       └── migrations/         # 순차 SQL 마이그레이션 파일 (예: 0001-to-0002.sql)
└── dist/                       # npm run build 후 단 하나의 <App>.html (--with https 시 index.html)
```

기본 제공 스크립트:
- `npm run dev` — `127.0.0.1`에서 Vite 개발 서버 실행 (`directions/` 접근 시 `403`)
- `npm run build` — `dist/<App>.html` 단일 파일 빌드 및 자동 아티팩트 검증
- `npm run preview` — 로컬 HTTP 미리보기(`file://` 검증 대체 불가)
- `npm run lint` — `eslint .` 정적 검사
- `npm run validate` — `htmlxl validate dist` 실행

---

## 설정 (`htmlxl.config.js`)

```js
export default {
	app: {
		id: 'my-notes', // 브라우저 저장소 격리 및 덮어쓰기 보호에 사용되는 고유 App ID
		name: 'My Notes',
		version: '0.1.0', // 생략 시 package.json version 사용
	},
	profile: 'stateful', // 필수: 'stateless' | 'stateful'
	modules: ['sqlite', 'protect'], // 공식 모듈: 'sqlite' | 'https' | 'd1' | 'protect'
	output: {
		filename: 'MyNotes.html', // dist/ 출력 파일명 ('https' 포함 시 기본값 'index.html')
	},
	database: {
		// stateful('sqlite') 전용 (stateless에서 설정 시 오류)
		schema: './src/database/schema.sql',
		migrations: './src/database/migrations',
		// schemaVersion: 1, // 생략 시 migrations 최고 toVersion 또는 1 자동 추론
	},
	persistence: {
		// stateful('sqlite') 전용 (stateless에서 설정 시 오류)
		autosave: true, // 주기적 IndexedDB 체크포인트 스냅샷 활성화
		checkpointIntervalMs: 60000, // 자동 체크포인트 주기(ms, 기본 60초)
		autoSaveFile: false, // 선택: 체크포인트 시 활성 파일 핸들 자동 쓰기 (기본값 OFF)
	},
	// https: { // 'https' 모듈 선택 시 ('sqlite'와 동시 사용 금지)
	// 	referrer: 'strict-origin-when-cross-origin', // 기본값 (또는 'no-referrer')
	// 	meta: { description: '단일 파일 HTTPS 웹 앱', canonical: 'https://example.com/' },
	// },
	// d1: { // 'd1' 모듈 선택 시 (network.enabled: true 및 allowedOrigins 필수)
	// 	timeoutMs: 15000,
	// },
	// protect: { // 'protect' 모듈 선택 시 ('sqlite' 또는 'd1' 필수)
	// 	mode: 'optional', // 'optional' (기본값) | 'required'
	// 	autoLockMinutes: 0, // 기본값 0(꺼짐); 양수 지정 시 유휴 자동 잠금 활성
	// 	seed: './src/database/seed.sql', // 선택 (sqlite + protect): 빌드 시 실행 후 암호화 내장
	// },
	network: {
		enabled: false, // 기본 오프라인: CSP connect-src 'none' 강제
		// allowedOrigins: ['https://api.example.workers.dev'], // enabled: true일 때만 와일드카드 없는 순수 HTTPS origin 허용
	},
};
```

> 알 수 없는 설정 키, 충돌 모듈 조합(`https` + `sqlite`), 저장소 백엔드 누락(`sqlite`/`d1` 없는 `protect`), 비밀값 성격의 키(`passphrase`, `apiToken`, `secret`, `accountId` 등)는 빌드·시작 검증에서 `CONFIG_INVALID` / `MODULE_CONFLICT` / `MODULE_DEPENDENCY_MISSING` 오류로 즉시 차단됩니다. 빌드 시드 암호는 반드시 `HTMLXL_PROTECT_PASSPHRASE` 환경 변수로 전달하세요.

---

## 애플리케이션 개발 가이드

### Core 생명주기 (`stateless` / `stateful`)

`src/main.js`에서 `'virtual:htmlxl/app'`을 한 번 import하면 전역 `globalThis.HtmlXL` 인스턴스가 등록됩니다.

```js
import 'virtual:htmlxl/app';
import './styles/main.css';

await HtmlXL.start({
	mount(app) {
		const root = document.getElementById('app');
		root.textContent = `${app.info.appName} v${app.info.appVersion} (${app.info.profile})`;
	},
});
```

주요 Core API:
- `HtmlXL.info` — `{ appId, appName, appVersion, frameworkVersion, formatVersion, profile }` (동결 객체)
- `HtmlXL.config` — 정규화된 설정 객체
- `HtmlXL.status` — `'CREATED' | 'INITIALIZING' | 'RUNNING' | 'DISPOSING' | 'DISPOSED' | 'FAILED'`
- `HtmlXL.capabilities` — 현재 프로파일에 필요한 브라우저 API 탐지 결과
- `HtmlXL.hasModule(id)` — `'sqlite'`, `'storage'`, `'https'`, `'d1'`, `'protect'` 활성화 여부 확인
- `HtmlXL.events` — 표준 `EventTarget` (`app:*`, `storage:*`, `d1:*`, `protect:*` 이벤트 발생)
- `await HtmlXL.start({ mount })` / `await HtmlXL.dispose()` — 초기화·마운트 실패 시 이미 초기화된 모듈을 역순으로 안전하게 롤백

### SQLite 데이터베이스 (`HtmlXL.db`)

`profile: 'stateful'` (`--with sqlite`)일 때 활성화되며, 모든 SQL은 Dedicated Web Worker 내부의 FIFO 큐에서 순차 실행됩니다.

```js
// 조회 (PRAGMA query_only = ON 강제)
const notes = await HtmlXL.db.all(
	'SELECT id, title FROM notes WHERE archived = ? ORDER BY updated_at DESC',
	[0],
);
const single = await HtmlXL.db.get('SELECT * FROM notes WHERE id = ?', ['n-1']);
const total = await HtmlXL.db.scalar('SELECT COUNT(*) FROM notes');

// 즉시 쓰기
const res = await HtmlXL.db.run(
	'INSERT INTO notes(id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
	['n-1', '안녕하세요', '오프라인 SQLite', now, now],
);

// 원자적 배치 트랜잭션 (중간 단계 실패 시 전체 롤백)
await HtmlXL.db.transaction([
	{ sql: 'INSERT INTO tags(name) VALUES (?)', params: ['local'] },
	{ sql: 'UPDATE notes SET updated_at = ? WHERE id = ?', params: [now, 'n-1'] },
]);
```

적용되는 SQL 안전 가드:
- **단일 구문 및 파라미터 바인딩 강제:** 위치 바인딩(`?`) 및 이름 바인딩(`{ ':id': 1 }`) 지원. `null`, 유한 `number`, `bigint`(64비트 정수 무손실), `string`, `Uint8Array`(`BLOB`) 허용. `undefined`, `NaN`, `Infinity`, 다중 세미콜론(`;`) 구문 차단.
- **런타임 DDL / PRAGMA / 트랜잭션 제어 차단:** `CREATE`, `ALTER`, `DROP`, `PRAGMA`, `ATTACH`, `VACUUM`, `BEGIN`, `COMMIT`, `ROLLBACK`은 앱 쿼리 API에서 차단되며 `schema.sql`과 `migrations/`로만 관리됩니다.
- **시스템 메타데이터 보호 및 타임아웃 종료:** `__htmlxl_*` 테이블 직접 읽기·쓰기를 차단(세션 `TEMP TRIGGER` 포함)하며, 응답 시간이 초과된 쿼리는 멈춘 Dedicated Worker를 즉시 종료(`WORKER_TERMINATED`)합니다.
- **외래 키 무결성:** 초기화 및 `export()` 이후에도 `PRAGMA foreign_keys = ON`을 항상 유지·재적용합니다.

### 영속성 · Self-Save · 백업 · 복구 (`HtmlXL.storage`)

`profile: 'stateful'` 전용 영속성 API입니다:

```js
// 1. SQLite COMMIT 전, 브라우저 Draft 저장소(localStorage -> IndexedDB 폴백)에 지연 작업 기록
await HtmlXL.storage.stage({
	key: 'note:n-1:edit',
	replaceable: true, // 같은 key의 미적용 편집만 안전하게 병합(coalesce)
	sql: 'UPDATE notes SET content = ? WHERE id = ?',
	params: ['수정된 초안 내용', 'n-1'],
});

// 2. 대기 중인 Draft를 SQLite 트랜잭션으로 반영하고 SHA-256 검증 스냅샷을 IndexedDB에 최대 2개 보존
await HtmlXL.storage.checkpoint();

// 3. HTML 파일 저장 (반드시 클릭 핸들러 안에서 선행 await 없이 즉시 호출!)
saveBtn.addEventListener('click', () => {
	HtmlXL.storage.save().then((result) => {
		// result.status: 'saved' | 'download-requested' | 'cancelled'
		console.log(result);
	});
});

// 4. 추가 저장/백업/복구 API
await HtmlXL.storage.saveAs(); // 새 대상 파일 선택 후 저장
await HtmlXL.storage.download(); // 브라우저 다운로드 복사본 요청 ('download-requested')
await HtmlXL.storage.backup(); // data-backup="true" 마커가 포함된 독립 백업 HTML 생성
await HtmlXL.storage.import(file); // 비실행 데이터 블록 추출 (기본 mode: 'independent')
HtmlXL.storage.getStatus(); // { draft, database, checkpoint, file, storageMode, documentId, lineageId, revisions }
HtmlXL.storage.configure({ autosave: true, checkpointIntervalMs: 300000, autoSaveFile: false });
```

> **사용자 활성화(Transient Activation) 규칙:** 브라우저 파일 선택기(`showSaveFilePicker`) 권한을 유지하려면 클릭 이벤트 핸들러 내부에서 선행 `await` 없이 바로 `HtmlXL.storage.save()` / `saveAs()`를 호출해야 합니다. 사용자가 파일 선택을 취소하면 예외가 아닌 `{ status: 'cancelled', method: 'direct' }`를 반환하며 자동으로 다운로드를 띄우지 않습니다.

### 스키마 마이그레이션 (`src/database/migrations/`)

새 문서 생성용 최신 스키마는 `src/database/schema.sql`에 유지하고, 기존 저장 파일의 스키마 업그레이드 SQL은 `src/database/migrations/`에 순차 파일로 작성합니다.

- 파일명 규칙: `0001-to-0002.sql`, `0002-to-0003.sql` 등 1씩 증가하는 순차 버전.
- 구버전 임베디드 HTML(`PRAGMA user_version < schemaVersion`)을 열면 마이그레이션 직전 바이너리 스냅샷을 IndexedDB에 백업한 뒤, 각 단계를 트랜잭션(`BEGIN IMMEDIATE ... COMMIT`)과 무결성/외래 키 검사로 안전하게 적용합니다.
- 더 미래 버전의 스키마(`user_version > schemaVersion`)이거나 중간 단계 파일이 누락된 경우 자동 다운그레이드하지 않고 쓰기를 중단(`schema-migration-blocked`)합니다.

### 정적 HTTPS 호스팅 (`HtmlXL.https`)

`--with https` 선택 시 활성화됩니다. 엄격한 CSP와 기본 오프라인 정책을 유지하면서 정적 HTTPS 호스트(Cloudflare Pages, Netlify, Vercel, GitHub Pages)에 단일 파일로 배포할 수 있게 구성합니다:

```js
const env = HtmlXL.https.getInfo();
// { protocol: 'https:', origin: 'https://...', isHttps: true, isLocalhost: false, isFile: false, isSecureContext: true }
```

- **기본 출력 `dist/index.html`:** `<meta name="referrer">`, CSP `upgrade-insecure-requests`, HTML 이스케이프된 SEO / Open Graph `<meta>` 태그를 단일 `dist/index.html`에 포함합니다.
- **Mixed Content 및 외부 manifest 차단:** 빌드 및 `htmlxl validate` 시 비보안 `http://` · 프로토콜 상대 `//` URL과 외부 `<link rel="manifest">` 참조를 차단합니다.
- **호스트 보안 헤더 강제 없음:** HSTS, `X-Content-Type-Options`, `frame-ancestors`용 `_headers` / `vercel.json` 파일 생성 여부는 사용자가 자유롭게 선택합니다(예시: [`docs/api/https.md`](docs/api/https.md)).
- **`sqlite`와 상호 배제:** 정적 호스트에서는 호스팅된 HTML을 Self-Save로 덮어쓸 수 없으므로 원격 영속성이 필요할 때는 `--with https d1` 또는 `--with https protect d1`을 사용합니다.

### Cloudflare D1 어댑터 (`HtmlXL.d1`)

`--with d1` (`--with https d1`, `--with https protect d1`) 선택 시 활성화됩니다. 브라우저에서 원시 SQL이나 Cloudflare API 토큰을 직접 다루지 않고, **사용자 소유 Cloudflare Worker**와 액션 기반 RPC로 통신합니다:

```js
import { createD1Transport } from './d1/transport.js';

// 전송 어댑터 설정 (브라우저 스토리지 토큰 대신 HttpOnly; Secure; SameSite=Strict 쿠키 권장)
HtmlXL.d1.configure({
	transport: createD1Transport({
		endpoint: 'https://api.example.workers.dev/d1',
		credentials: 'include',
	}),
});

// 이름 기반 도메인 액션 호출 (공백·세미콜론·원시 SQL 키워드 차단)
const { data } = await HtmlXL.d1.invoke('notes.list', { limit: 20 }, { mode: 'read' });

// 원자적 배치 호출 (Worker 내부에서 env.DB.batch(...)로 처리)
await HtmlXL.d1.batch([
	{ action: 'notes.upsert', payload: { id: 'n-1', title: '안녕하세요' } },
	{ action: 'audit.log', payload: { action: 'upsert', id: 'n-1' } },
]);

HtmlXL.d1.getStatus(); // { configured, networkEnabled, allowedOrigins, busy, pendingCount, timeoutMs, lastError }
```

- **네트워크 및 토큰 유출 차단:** `network.enabled: true` 및 `network.allowedOrigins`에 순수 `https://` Worker origin 등록이 필수입니다. `api.cloudflare.com/client/v4/accounts/...` URL 및 비밀값 설정 키는 빌드·검증·전송 단계에서 차단됩니다.
- **쓰기 타임아웃 정직성:** 읽기(`mode: 'read'`) 요청 타임아웃은 `D1_TIMEOUT`, 변경 쓰기(`mode: 'write'`) 및 `batch()` 타임아웃·연결 끊김은 원격 커밋 여부를 알 수 없으므로 자동 재시도하지 않고 **`D1_UNCERTAIN_WRITE`** 를 발생시킵니다.
- **클라이언트만 기본 스캐폴딩:** 참고용 Worker 파일은 사용자가 원할 때 `src/` 바깥(예: `worker/index.js`)에 두어 `dist/index.html` 번들에 포함되지 않도록 유지합니다. 자세한 내용: [`docs/api/d1.md`](docs/api/d1.md), [`docs/recipes/static-https-d1-worker.md`](docs/recipes/static-https-d1-worker.md).

### 클라이언트 암호화 (`HtmlXL.protect`)

`--with sqlite protect` 또는 `--with https protect d1` 선택 시 활성화됩니다. 외부 암호화 라이브러리 없이 표준 브라우저 **Web Crypto (`crypto.subtle`)** 만 사용합니다:

- **암호화 설계:** `PBKDF2-SHA-256` (`600,000`회 기본, 복호화 시 `100,000–5,000,000` 범위 강제, 16B+ salt)로 256-bit KEK를 유도해 무작위 256-bit DEK를 감싸고, 데이터는 `AES-256-GCM`(매 암호화마다 새 12B IV + `{ appId, scopeId, purpose, rawHeaderJson }` AAD 바인딩)으로 `HXLENC\x01` 포맷에 저장합니다. Web Crypto 미지원 환경에서는 평문 폴백 없이 즉시 실패(`PROTECT_CRYPTO_UNAVAILABLE`)합니다.
- **로컬 `sqlite + protect` (3계층 무평문):** HTML 내장 `#htmlxl-database`(`data-encrypted="true"`), `IndexedDB` 체크포인트 스냅샷(`HXLENC-SNAP-1`), 브라우저 Draft(`HXLENC-DRAFT-1`, 평문 Draft 다운그레이드 거부) 3계층을 모두 암호화합니다. 잠금 상태에서는 잠금 해제 전까지 `HtmlXL.start({ mount })` 실행을 지연하며, 유휴 자동 잠금(기본 `autoLockMinutes: 0`), `changePassphrase()` 시 새 DEK + `keyEpoch` 회전, `keyEpoch` 충돌 복구, 암호화 백업 `HtmlXL.storage.import(file, { passphrase })`, `mode: 'optional'` 활성화 시 기존 평문 디스크 파일 경고를 제공합니다.
- **빌드 시 초기 데이터 암호화 (`protect.seed`):** `protect.seed: './src/database/seed.sql'`을 지정하고 초기 암호를 환경 변수로 전달하면 빌드 시점에 `seed.sql`을 검증·실행·암호화해 내장하며, `dist/<App>.html`에 평문 시드나 암호가 남지 않는지 자동 검증합니다:
  ```powershell
  $env:HTMLXL_PROTECT_PASSPHRASE="initial-buyer-passphrase"
  npm run build
  Remove-Item Env:HTMLXL_PROTECT_PASSPHRASE
  ```
- **원격 `d1 + protect` (Zero-Knowledge E2EE):** 잠금 해제 전까지 D1 호출을 `PROTECT_LOCKED`로 차단하며(`{ protected: false }`로 인증된 키 번들 조회만 예외 허용), 브라우저 안에서만 암호화·복호화합니다:
  ```js
  // 잠금 상태에서 인증된 사용자의 wrapped keyBundle만 조회 후 브라우저에서 잠금 해제
  const { data } = await HtmlXL.d1.invoke('vault.getKeyBundle', {}, { mode: 'read', protected: false });
  await HtmlXL.protect.unlockWithKeyBundle(data.keyBundle, userPassphrase);

  // D1 전송 전 암호화 / 조회 후 브라우저 복호화
  const ciphertext = await HtmlXL.protect.encryptData({ title: '비밀 메모' }, { scopeId: 'notes' });
  await HtmlXL.d1.invoke('notes.upsert', { id: 'n-1', ciphertext }, { mode: 'write' });
  const plain = await HtmlXL.protect.decryptData(ciphertext, { scopeId: 'notes' });

  // 암호 변경(DEK 회전) 또는 즉시 잠금(메모리 키 소거 및 SQLite Worker 종료)
  await HtmlXL.protect.changePassphrase(oldPass, newPass);
  await HtmlXL.protect.lock();
  ```

자세한 내용: [`docs/api/protect.md`](docs/api/protect.md), [`docs/recipes/protected-vault.md`](docs/recipes/protected-vault.md).

---

## Headless System UI (`htmlxl/system-ui`)

선택적으로 가져다 쓸 수 있는 **기본 무스타일(Unstyled-by-default)** 접근성 네이티브 DOM UI 마운트 함수입니다. 공개 `HtmlXL` API와 이벤트만 사용하며, 필요하면 `import 'htmlxl/system-ui/basic.css'`로 최소 스코프 CSS를 켤 수 있습니다.

```js
import 'virtual:htmlxl/app';
import 'htmlxl/system-ui/basic.css'; // 선택 사항: :where 스코프 기반 최소 스타일
import {
	mountBackupControls,
	mountProtectGate,
	mountProtectSettings,
	mountRecoveryControls,
	mountSaveControls,
	mountSaveStatus,
	mountStorageSettings,
	mountSystemError,
} from 'htmlxl/system-ui';

// 시작 단계 잠금/충돌/복구 교착을 막기 위해 HtmlXL.start() 전에 마운트 권장
mountProtectGate(document.getElementById('protect-gate-host')); // --with protect 사용 시
mountRecoveryControls(document.getElementById('recovery-host'));
mountSystemError(document.getElementById('error-host'));

await HtmlXL.start({
	mount() {
		mountSaveControls(document.getElementById('save-controls'));
		mountSaveStatus(document.getElementById('save-status'));
		mountStorageSettings(document.getElementById('storage-settings'));
		mountBackupControls(document.getElementById('backup-controls'));
		mountProtectSettings(document.getElementById('protect-settings')); // --with protect 사용 시
	},
});
```

- 모든 마운트 함수는 `{ element, update(), dispose() }` 핸들을 반환합니다(동일 호스트에 `dispose()` 없이 중복 마운트하면 오류 발생).
- **`mountProtectGate(root, { getKeyBundle?, onUnlock?, onSetup?, messages? })`** 는 `HtmlXL.start()` 이전에 마운트해 잠금 해제 및 초기 암호 설정(`needs-setup`)을 처리합니다(최소 8자, 암호 확인 일치, 복구 불가 동의 체크 필수, 입력값 즉시 초기화).
- **`mountProtectSettings(root, { messages? })`** 는 지금 잠금, 암호화 켜기/끄기(`optional` 모드), 암호 변경(DEK 회전), 유휴 자동 잠금 시간 설정을 제공합니다.
- **`mountSystemError(root, { messages? })`** 는 `app:error`, `storage:error`, `d1:error`를 수신하며 원시 SQL 문구를 자동 마스킹합니다.
- `options.messages` 사전을 전달해 한글 등 원하는 문구로 손쉽게 교체할 수 있습니다(`DEFAULT_MESSAGES` 참고).
- `data-hxl-component`, `data-hxl-part`, `data-hxl-state` 공개 CSS 계약과 `--hxl-ui-bg`, `--hxl-ui-text`, `--hxl-ui-border`, `--hxl-ui-accent`, `--hxl-ui-danger`, `--hxl-ui-radius`, `--hxl-ui-gap` 변수를 지원합니다.

---

## 저장 상태의 정확한 구분 (Save Status Honesty)

HtmlXL은 브라우저 임시 반영과 실제 디스크 `.html` 파일 쓰기 완료를 명확히 구분합니다:

| 단계 | API | 실제 보장 범위 | Draft 삭제 여부 |
|---|---|---|---|
| **Draft 기록** | `storage.stage()` | `localStorage`(또는 `IndexedDB` 폴백)에 작업 기록, SQLite 미반영 | 유지 |
| **SQLite / Checkpoint 완료** | `db.run()` / `storage.checkpoint()` | Worker SQLite COMMIT + SHA-256 스냅샷을 `IndexedDB`에 보존 (`.html` 파일 미저장) | IDB 보존 확인된 작업만 정리 |
| **파일 저장 완료 (`'saved'`)** | `storage.save()` / `saveAs()` | File System Access API 직접 쓰기 및 `writable.close()` 완료 확인 | 삭제 |
| **다운로드 요청 (`'download-requested'`)** | `storage.download()` (또는 폴백) | 브라우저 다운로드 시작만 요청(실제 저장 위치/완료 여부는 브라우저가 미통보) | **유지** (복구 Draft 삭제 금지) |

---

## 보안 모델 (Security Model)

### 프레임워크가 기본 강제하는 방어선
- **SQL · XSS 방어 가드:** 단일 SQL 문장 강제, `__htmlxl_*` 읽기·쓰기 차단, 응답 시간 초과 시 SQLite Dedicated Worker 강제 종료, 소비자 `eslint.config.js` 기본 보안 규칙(`innerHTML`/`outerHTML`/`insertAdjacentHTML`/`document.write`, `eval`/`new Function`, `javascript:` URL, SQL 템플릿 문자열 보간 차단).
- **단일 HTML CSP 및 무결성:** 기본 오프라인(`connect-src 'none'`), 인라인 스크립트/스타일 SHA-256 CSP 해시(`--with https` 시 `upgrade-insecure-requests` 포함), HTML5 `</script>` 및 `<!--` 탈출 이스케이프, 불변 초기 HTML 캡처, 비공개 내부 브릿지(전역 `Symbol.for` 미노출), 비실행 `storage.import()`의 스키마 `TRIGGER`/`VIEW` 검증 및 크기 상한.
- **인증 암호화 (`--with protect`):** 무의존 Web Crypto(`PBKDF2-SHA-256` 60만 회 기본 / `10만–500만` 범위 강제 + `AES-256-GCM` + AAD), HTML·Snapshot·Draft 3계층 암호화, 평문 Draft 다운그레이드 거부, 암호 변경 시 DEK 전체 회전.

### 배포 환경별 개발자 책임

| 배포 환경 | 핵심 위협 경계 | 권장 보안 수칙 |
|---|---|---|
| **로컬 전용 (`file://`)** | Chrome/Edge는 모든 `file://` 파일이 `localStorage`/`IndexedDB`를 공유하며, 미암호화 HTML 파일은 디스크에서 평문 열람 가능. | 민감 데이터 앱은 `--with sqlite protect` 사용, DB 값은 `textContent`(리치 텍스트는 검증된 sanitizer)로 렌더링, `protect:locked` 이벤트 수신 시 복호화된 DOM 즉시 비우기. |
| **정적 호스팅 (`https://`)** | `<meta>` CSP는 `frame-ancestors`·HSTS를 설정할 수 없고, 동일 오리진 하위 경로(`user.github.io/app1`·`/app2`)는 브라우저 저장소를 공유하며, 원격 D1 Worker는 다중 사용자 보안 경계임. | **독립 서브도메인**으로 배포하고, 호스트 HTTP 보안 헤더(`frame-ancestors 'none'`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Opener-Policy: same-origin`) 설정 및 Worker 측 세션 인증(`HttpOnly; Secure; SameSite=Strict` 쿠키 권장)·`Origin`/`Content-Type` CSRF 검증·`.bind()` 바인딩·`user_id` 테넌트 격리·Rate Limiting 적용. |

세부 체크리스트와 레시피는 [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md), [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md), [`docs/api/https.md`](docs/api/https.md), [`docs/api/protect.md`](docs/api/protect.md), [`docs/recipes/static-https-d1-worker.md`](docs/recipes/static-https-d1-worker.md)를 참고하세요.

---

## 오프라인 `file://` 실행 검증

1. `npm run build` 및 `npm run validate`를 실행합니다.
2. 생성된 `dist/<App>.html` 파일을 프로젝트 밖의 깨끗한 임시 폴더로 복사합니다.
3. 실행 중인 dev / preview 서버를 모두 종료합니다.
4. Chrome 또는 Edge에서 DevTools **Network → Offline**을 켠 상태로 복사한 `.html` 파일을 `file://`로 직접 엽니다.
5. 콘솔 오류 0건, CSP 위반 0건, 외부 네트워크 요청 0건인지 확인합니다.
6. `stateful` 앱이라면 메모/레코드를 추가·저장한 뒤, **저장된 `.html` 파일만** 다른 브라우저 또는 새 프로필(`localStorage`/`IndexedDB`가 비어 있는 상태)로 옮겨 열어 데이터가 그대로 복원되는지 확인합니다.

---

## 패키지 공개 경로 (Subpath Exports)

| Import 경로 | 역할 |
|---|---|
| `htmlxl/vite` | `htmlxl(config)` Vite 플러그인, HTML Composer, 정적 Validator |
| `htmlxl/system-ui` | 선택적 Headless System UI 마운트 함수 및 `DEFAULT_MESSAGES` |
| `htmlxl/system-ui/basic.css` | 선택적 `:where(...)` 스코프 기본 스타일시트 |
| `htmlxl` | Core 런타임 (`runtime/core`) |
| `htmlxl/sqlite` | SQLite Dedicated Worker 런타임 (`runtime/sqlite`) |
| `htmlxl/persistence` | 영속성 · Self-Save · 복구 · 백업 · 마이그레이션 모듈 (`runtime/selfsave`) |
| `htmlxl/filesystem` | File System Access 쓰기 및 대상 파일 검증 (`runtime/filesystem`) |
| `htmlxl/https` | 정적 HTTPS 호스팅 런타임 모듈 (`runtime/https`) |
| `htmlxl/d1` | Cloudflare Worker D1 RPC 어댑터 모듈 (`runtime/d1`) |
| `htmlxl/protect` | 무의존 Web Crypto 암호화 모듈 (`runtime/protect`) |

*(일반 앱 진입점 `src/main.js`에서는 런타임 모듈을 수동 조합하지 않고 `htmlxl/vite`가 제공하는 `'virtual:htmlxl/app'`을 import해 사용합니다.)*

---

## 참조 쇼케이스 예제

- [`examples/calculator/`](examples/calculator/) — **Stateless** 오프라인 계산기 (`Calculator.html`, 약 `22.84 kB`, SQLite/Worker/WASM 0B, 인라인 Pure CSS + SVG 에셋, `fetch()` 차단 SHA-256 CSP 검증)
- [`examples/notes/`](examples/notes/) — **Stateful** 오프라인 노트 앱 (`Notes.html`, 약 `1.07 MB`, Dedicated Worker `sql.js` 인라인 WASM, Draft/Checkpoint, Self-Save, Chrome ↔ Edge 클린 프로필 이식성 및 10회 연속 Self-Save 파일 크기 증가 `0 B` 검증)

---

## 지원 플랫폼 및 제한사항

| 등급 | 환경 | `v0.2.0` 검증 상태 |
|---|---|---|
| Primary | Windows 11 데스크톱 — Google Chrome (`159`), Microsoft Edge (`159`) 오프라인 `file://` 및 로컬 HTTP | Headless CDP 자동 검증 통과 (`stateless`, `sqlite`, `https`, `sqlite + protect`, `https + protect + d1`; `showSaveFilePicker` OS 대화상자 수동 클릭은 별도 확인 필요) |
| Secondary | macOS / Linux 데스크톱 (Chrome, Edge, Firefox, Safari), Android (Chrome, Samsung Internet) | `v0.2.0` 미검증 |
| Best Effort | iOS / iPadOS Safari 및 기타 최신 브라우저 | 미검증 (`showSaveFilePicker` 미지원 환경에서는 다운로드 폴백 동작) |
| Unsupported | 인앱 웹뷰, IE 및 ESM / Dedicated Worker / WebAssembly 미지원 구형 브라우저 | 미지원 |

주요 제약 사항(자세한 내용: [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md)):
- Chromium 계열 브라우저는 로컬 `file://` 경로를 하나의 공유 origin으로 취급합니다. HtmlXL은 `htmlxl:{appId}:{documentId}:...` 키 격리와 계보(lineage) 검증으로 충돌을 막습니다.
- `--with protect`를 사용하지 않으면 로컬 Draft, IndexedDB 스냅샷, HTML 내장 SQLite 바이너리가 평문으로 저장됩니다. 암호화가 필요하면 `--with sqlite protect` 또는 `--with https protect d1`을 사용하세요(단, 분실한 암호는 복구 불가).
- OS/브라우저 강제 종료 상황에서는 지연 flush되는 `localStorage`보다 완료(`oncomplete`)된 `IndexedDB` 트랜잭션의 내구성이 훨씬 높습니다.

---

## 상세 문서 (영문)

- [`llms.txt`](llms.txt) — 사람 및 AI용 문서 전체 인덱스
- [`docs/AGENTS.md`](docs/AGENTS.md) — 소비자 AI 에이전트 개발 계약서
- [`docs/QUICK_START.md`](docs/QUICK_START.md) — 프로젝트 생성, 빌드, `file://` 검증 가이드
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — 런타임, Worker, Self-Save 아키텍처
- [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md) — 웹 표준, SQL/DOM 안전 규약
- [`docs/PROJECT_STRUCTURE.md`](docs/PROJECT_STRUCTURE.md) — 앱 디렉터리 표준 구조
- [`docs/CONFIGURATION.md`](docs/CONFIGURATION.md) — `htmlxl.config.js` 전체 명세
- [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md) — 브라우저 지원, `file://` 한계 및 보안 경계
- API 레퍼런스: [`core`](docs/api/core.md) · [`sqlite`](docs/api/sqlite.md) · [`storage`](docs/api/storage.md) · [`https`](docs/api/https.md) · [`d1`](docs/api/d1.md) · [`protect`](docs/api/protect.md) · [`system-ui`](docs/api/system-ui.md) · [`events-errors`](docs/api/events-errors.md)
- 레시피: [`offline-calculator`](docs/recipes/offline-calculator.md) · [`stateful-notes`](docs/recipes/stateful-notes.md) · [`protected-vault`](docs/recipes/protected-vault.md) · [`static-https-d1-worker`](docs/recipes/static-https-d1-worker.md)
- 변경 이력: [`CHANGELOG.md`](CHANGELOG.md)

---

## 라이선스 및 제3자 고지

HtmlXL은 **[MIT License](LICENSE)** (`Copyright (c) 2026 1004XL`)로 배포됩니다. HtmlXL로 제작한 애플리케이션의 코드와 데이터 소유권은 제작자/사용자에게 있으며, `stateful` 산출물 HTML 내부의 비실행 블록(`<script id="htmlxl-licenses" type="text/plain">`)에는 HtmlXL 및 `sql.js`(MIT License) / SQLite(Public Domain) 고지가 Self-Save 이후에도 계속 보존됩니다.

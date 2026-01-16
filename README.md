# 간단한 Slack 봇

Slack에서 메시지를 받아 간단하게 응답하는 봇입니다.

## 기능

- 메시지 수신 및 응답
- 간단한 명령어 처리 (안녕, 도움말, 시간)

## 환경 변수 설정

`.env` 파일을 생성하고 다음 변수들을 설정하세요:

```env
# Slack Bot Configuration
BOT_TOKEN=xoxb-your-bot-token-here
SLACK_SIGNING_SECRET=your-signing-secret-here

# Slack App Token (Socket Mode 사용 시 필요)
SLACK_APP_TOKEN=xapp-your-app-token-here

# Server Configuration
PORT=3000

# Cursor Agent Configuration (선택사항)
CURSOR_API_KEY=your-cursor-api-key-here

# Work Directory Configuration (선택사항, 기본값: G:\repos\ML)
WORK_DIR=G:\repos\ML

# Output File Configuration (선택사항, 기본값: cursor-agent-output.txt)
OUTPUT_FILE=cursor-agent-output.txt

# Logging Configuration (선택사항, 기본값: INFO)
# 가능한 값: DEBUG, INFO, WARN, ERROR
LOG_LEVEL=INFO
```

## 설치 및 실행

1. 의존성 설치:

```bash
npm install
```

2. 환경 변수 설정 (`.env` 파일 생성)

3. 앱 실행:

```bash
npm start
```

또는

```bash
node app.js
```

## 사용 방법

### 슬래시 커맨드 사용

Slack 채널에서 슬래시(`/`)를 입력하면 사용 가능한 커맨드 목록이 표시됩니다. 다음 커맨드들을 사용할 수 있습니다:

#### 기본 커맨드
- `/ml [메시지]` - 일반적인 AI 에이전트 요청 (예: `/ml 배터리 SOC 예측 모델 찾아줘`)
  - 타임아웃 설정: `/ml timeout:120 배터리 모델 검색` (120초 타임아웃)

#### 이차전지 AI 연구 워크플로우 커맨드
- `/search [검색어]` - 배터리 관련 AI/ML 모델, 논문, 데이터셋 검색
  - 예: `/search battery state of charge prediction LSTM`
  
- `/design [요구사항]` - 배터리 AI/ML 모델 설계
  - 예: `/design SOC 예측을 위한 LSTM 모델 설계`
  
- `/download-data [데이터셋 정보]` - 배터리 데이터셋 다운로드 및 검증
  - 예: `/download-data NASA Battery Dataset`
  
- `/develop [설계 정보]` - 배터리 AI 모델 코드 개발
  - 예: `/develop 앞서 설계한 LSTM 모델을 PyTorch로 구현`
  
- `/train [모델 정보]` - 배터리 AI 모델 학습
  - 예: `/train LSTM SOC 예측 모델 학습`
  
- `/test [모델 정보]` - 배터리 AI 모델 테스트 및 평가
  - 예: `/test 학습된 LSTM 모델 성능 평가`

#### 연구 지원 커맨드
- `/analyze-literature [검색어 또는 논문 정보]` - 선행 연구 분석
  - 예: `/analyze-literature battery state estimation LSTM`
  
- `/define-problem [문제 설명]` - 문제 정의 및 명확화
  - 예: `/define-problem 배터리 SOC 예측 정확도 향상`
  
- `/analyze-patent [특허 번호 또는 특허 정보]` - 특허 분석
  - 예: `/analyze-patent US20210000000`
  
- `/suggest-ideas [맥락 또는 요구사항]` - 아이디어 제안
  - 예: `/suggest-ideas 배터리 수명 예측 모델 개발`
  
- `/verify-reliability [검증 대상 정보]` - 신뢰성 검증
  - 예: `/verify-reliability 배터리 SOC 예측 모델`
  
- `/validate-model [모델 정보]` - 모델 검증
  - 예: `/validate-model LSTM SOC 예측 모델`

**사용 예시:**
```
/search battery degradation prediction
/design 리튬이온 배터리 수명 예측을 위한 딥러닝 모델
/timeout:180 배터리 데이터셋 다운로드 및 전처리
```

### 일반 메시지 사용

슬래시 커맨드 없이 일반 메시지를 보내면 자동으로 AI 에이전트가 처리합니다:

- `안녕` / `hello` / `hi` → 인사 응답
- `도움말` / `help` → 사용 가능한 명령어 표시
- `시간` / `time` → 현재 시간 표시
- 기타 메시지 → 이차전지 AI 연구 전문가 관점에서 응답

**스레드 사용:**
- 슬래시 커맨드나 일반 메시지에 스레드로 답변하면 이전 대화 맥락이 자동으로 포함됩니다.
- 연속적인 대화를 위해 스레드 기능을 활용하세요.

## WSL cursor-agent 설치

이 봇은 `/ml` 슬래시 커맨드를 통해 WSL 환경의 cursor-agent를 실행합니다.

### 설치 단계

1. **WSL 터미널 열기**
   - Windows PowerShell이나 터미널에서 `wsl` 명령어를 실행하거나
   - WSL 배포판을 직접 실행합니다

2. **Cursor CLI 설치**
   WSL 내부에서 다음 명령어를 실행합니다:
   ```bash
   curl https://cursor.com/install -fsS | bash
   ```

3. **PATH 환경 변수 설정**
   설치 후 바이너리가 `~/.local/bin`에 설치되므로, 셸 설정 파일에 PATH를 추가합니다:
   
   **bash 사용 시:**
   ```bash
   echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
   source ~/.bashrc
   ```
   
   **zsh 사용 시:**
   ```bash
   echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
   source ~/.zshrc
   ```

4. **설치 확인**
   Windows PowerShell에서 다음 명령어로 설치를 확인합니다:
   ```powershell
   wsl cursor-agent --version
   ```
   
   또는 WSL 내부에서:
   ```bash
   cursor-agent --version
   ```

5. **사용 방법**
   Slack에서 `/ml [명령어]` 형식으로 사용하면 WSL을 통해 cursor-agent가 실행됩니다.

## Slack 앱 설정

1. [Slack API](https://api.slack.com/apps)에서 새 앱 생성
2. **OAuth & Permissions**에서 다음 스코프 추가:
   - `chat:write`
   - `channels:history`
   - `im:history`
3. **Event Subscriptions** 활성화:
   - `message.channels` 이벤트 구독
   - `message.im` 이벤트 구독 (DM 지원 시)
4. **Socket Mode** 사용 시:
   - Socket Mode 활성화
   - App-Level Token 생성 (`connections:write` 권한)

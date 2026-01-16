# 이전 프롬프트 백업

이 파일은 프롬프트 간소화 전의 원본 프롬프트를 백업한 것입니다.

---

## 도메인 프롬프트 (접두사)

```javascript
function getDomainFocusPrefix() {
  return `이차전지 AI 연구 전문가입니다. 이차전지 + AI + ML + DL 관점으로 답변해주세요.\n\n`;
}
```

---

## 환각 방지 규칙

```javascript
function getAntiHallucinationSuffix(taskType) {
  const baseRule = `\n중요: 확실하지 않은 정보는 "확인 필요"라고 명시하세요. 출처(URL, 논문 제목, 저자)를 반드시 명시하세요.`;
  
  const taskSpecific = {
    search: ` 검색 결과는 출처를 반드시 명시하세요.`,
    literature: ` 선행 연구 분석은 출처(URL, 논문 제목, 저자)를 명시하세요.`,
    develop: ` 코드는 실제로 실행 가능해야 합니다.`,
    train: ` 학습 결과는 실제 수치만 보고하세요.`,
    test: ` 테스트 결과는 실제 계산된 지표만 보고하세요.`,
    patent: ` 특허 분석은 특허 번호와 출원인을 명시하세요.`
  };
  
  return baseRule + (taskSpecific[taskType] || '');
}
```

---

## 슬래시 커맨드별 프롬프트 함수

### buildSearchPrompt

```javascript
function buildSearchPrompt(query) {
  return `${getDomainFocusPrefix()}배터리(battery) 관련 AI/ML 모델, 논문, 데이터셋을 검색하고 분석해주세요.

요청: ${query}

다음 사항을 반드시 포함해주세요:
1. 논문/모델의 정확한 제목, 저자, 출처 (URL 포함)
2. 모델의 아키텍처 및 주요 특징
3. 사용된 데이터셋 정보
4. 성능 지표 (가능한 경우)
5. 코드/구현체가 공개되어 있는지 여부

${getAntiHallucinationSuffix('search')}`;
}
```

### buildDesignPrompt

```javascript
function buildDesignPrompt(requirements) {
  return `${getDomainFocusPrefix()}배터리(battery) 관련 AI/ML 모델을 설계해주세요.

요구사항: ${requirements}

다음 사항을 포함한 상세한 설계 문서를 작성해주세요:
1. 문제 정의 (배터리 예측/분류/최적화 등)
2. 입력 데이터 특성
3. 모델 아키텍처 설계 (레이어, 파라미터 수 등)
4. 손실 함수 및 최적화 방법
5. 평가 지표
6. 예상 성능 및 한계

${getAntiHallucinationSuffix('design')}`;
}
```

### buildDownloadPrompt

```javascript
function buildDownloadPrompt(datasetInfo) {
  return `${getDomainFocusPrefix()}배터리(battery) 관련 데이터셋을 다운로드하고 검증해주세요.

데이터셋 정보: ${datasetInfo}

다음 작업을 수행해주세요:
1. 데이터셋 URL 확인 및 다운로드
2. 다운로드된 파일 검증 (크기, 형식, 무결성)
3. 데이터 구조 및 스키마 확인
4. 샘플 데이터 미리보기
5. 데이터 전처리 필요 사항 파악

${getAntiHallucinationSuffix('download')}`;
}
```

### buildDevelopPrompt

```javascript
function buildDevelopPrompt(designInfo) {
  return `${getDomainFocusPrefix()}배터리(battery) AI 모델을 개발(코드 작성)해주세요.

설계 정보: ${designInfo}

다음 작업을 수행해주세요:
1. Python 코드 작성 (PyTorch/TensorFlow/Keras 사용)
2. 모델 아키텍처 구현
3. 데이터 로딩 및 전처리 코드
4. 학습 루프 구현
5. 기본적인 에러 핸들링
6. 코드 주석 및 문서화

${getAntiHallucinationSuffix('develop')}`;
}
```

### buildTrainPrompt

```javascript
function buildTrainPrompt(modelInfo, trainingConfig) {
  return `${getDomainFocusPrefix()}배터리(battery) AI 모델을 학습시켜주세요.

모델 정보: ${modelInfo}
학습 설정: ${trainingConfig}

다음 작업을 수행해주세요:
1. 데이터 로딩 및 검증
2. 모델 초기화
3. 학습 실행 (진행 상황 로깅)
4. 검증 손실 모니터링
5. 체크포인트 저장
6. 학습 곡선 시각화 (가능한 경우)

${getAntiHallucinationSuffix('train')}`;
}
```

### buildTestPrompt

```javascript
function buildTestPrompt(modelInfo, testConfig) {
  return `${getDomainFocusPrefix()}배터리(battery) AI 모델을 테스트하고 평가해주세요.

모델 정보: ${modelInfo}
테스트 설정: ${testConfig}

다음 작업을 수행해주세요:
1. 테스트 데이터 로딩
2. 모델 로드 (체크포인트)
3. 예측 수행
4. 성능 지표 계산 (MAE, RMSE, R² 등)
5. 결과 시각화 (가능한 경우)
6. 오류 분석 및 개선 제안

${getAntiHallucinationSuffix('test')}`;
}
```

### buildAnalyzeLiteraturePrompt

```javascript
function buildAnalyzeLiteraturePrompt(query) {
  return `${getDomainFocusPrefix()}배터리(battery) 관련 선행 연구를 분석해주세요.

요청: ${query}

다음을 반드시 포함해주세요:
1. 논문 제목, 저자, 출처 (URL 필수, DOI 가능한 경우 포함)
2. 핵심 내용 요약
3. 연구 방법론 및 접근 방식
4. 주요 결과 및 성능 지표
5. 한계점 및 개선 가능성
6. 우리 연구와의 연관성

${getAntiHallucinationSuffix('literature')}`;
}
```

### buildDefineProblemPrompt

```javascript
function buildDefineProblemPrompt(problemDescription) {
  return `${getDomainFocusPrefix()}배터리(battery) AI 연구를 위한 문제를 정의하고 명확화해주세요.

문제 설명: ${problemDescription}

다음을 포함한 상세한 문제 정의 문서를 작성해주세요:
1. 문제의 배경 및 동기
2. 구체적인 문제 정의
3. 연구 목표 및 기대 결과
4. 제약 조건 및 가정
5. 평가 기준 및 성공 지표
6. 관련 선행 연구와의 차별점

${getAntiHallucinationSuffix('problem')}`;
}
```

### buildAnalyzePatentPrompt

```javascript
function buildAnalyzePatentPrompt(patentInfo) {
  return `${getDomainFocusPrefix()}배터리(battery) 관련 특허를 분석해주세요.

특허 정보: ${patentInfo}

다음을 반드시 포함해주세요:
1. 특허 번호 및 출원 정보 (가능한 경우)
2. 특허의 핵심 기술 내용
3. 주요 청구항 요약
4. 기술적 특징 및 장점
5. 우리 연구에의 적용 가능성
6. 관련 특허 또는 논문과의 비교

${getAntiHallucinationSuffix('patent')}`;
}
```

### buildSuggestIdeasPrompt

```javascript
function buildSuggestIdeasPrompt(context) {
  return `${getDomainFocusPrefix()}배터리(battery) AI 연구를 위한 아이디어를 제안해주세요.

맥락: ${context}

다음을 포함한 아이디어 제안서를 작성해주세요:
1. 선행 연구 및 특허 분석 결과 요약
2. 발견된 연구 공백 (research gap)
3. 제안 아이디어 (3-5개)
4. 각 아이디어의 실현 가능성 평가
5. 예상 기여도 및 혁신성
6. 구현 우선순위 및 로드맵

${getAntiHallucinationSuffix('ideas')}`;
}
```

### buildVerifyReliabilityPrompt

```javascript
function buildVerifyReliabilityPrompt(targetInfo) {
  return `${getDomainFocusPrefix()}배터리(battery) AI 모델 또는 연구 결과의 신뢰성을 검증해주세요.

대상: ${targetInfo}

다음을 포함한 신뢰성 검증 보고서를 작성해주세요:
1. 검증 대상 및 범위
2. 검증 방법론
3. 데이터 품질 평가
4. 모델/결과의 재현성 검토
5. 불확실성 분석
6. 신뢰성 점수 및 개선 제안

${getAntiHallucinationSuffix('reliability')}`;
}
```

### buildValidateModelPrompt

```javascript
function buildValidateModelPrompt(modelInfo) {
  return `${getDomainFocusPrefix()}배터리(battery) AI 모델을 검증해주세요.

모델 정보: ${modelInfo}

다음을 포함한 모델 검증 보고서를 작성해주세요:
1. 검증 방법 및 데이터셋
2. 성능 지표 계산 결과
3. 오류 분석
4. 모델의 강점 및 약점
5. 개선 제안
6. 실제 배포 가능성 평가

${getAntiHallucinationSuffix('validate')}`;
}
```

---

## 백업 일시

2026-01-14

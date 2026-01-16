require('dotenv').config();
const { App } = require('@slack/bolt');
const { spawn } = require('child_process');
const pty = require('node-pty');
const fs = require('fs').promises;
const fsSync = require('fs'); // fs.watch를 위해 동기 fs 모듈 추가
const path = require('path');

// 환경 변수 확인 (BOT_TOKEN 또는 SLACK_BOT_TOKEN 지원)
const botToken = process.env.BOT_TOKEN || process.env.SLACK_BOT_TOKEN;
if (!botToken) {
  console.error('❌ BOT_TOKEN 또는 SLACK_BOT_TOKEN이 설정되지 않았습니다. .env 파일을 확인하세요.');
  process.exit(1);
}

const signingSecret = process.env.SLACK_SIGNING_SECRET;
if (!signingSecret) {
  console.error('❌ SLACK_SIGNING_SECRET이 설정되지 않았습니다. .env 파일을 확인하세요.');
  process.exit(1);
}

// Slack 앱 초기화
const appConfig = {
  token: botToken,
  signingSecret: signingSecret,
};

// Socket Mode 사용 여부 확인
if (process.env.SLACK_APP_TOKEN) {
  appConfig.socketMode = true;
  appConfig.appToken = process.env.SLACK_APP_TOKEN;
  console.log('📡 Socket Mode로 실행됩니다.');
} else {
  appConfig.socketMode = false;
  console.log('🌐 HTTP 모드로 실행됩니다.');
}

const app = new App(appConfig);

// Cursor API 키 확인 (향후 HTTP API 통합 준비)
const cursorApiKey = process.env.CURSOR_API_KEY;
if (cursorApiKey) {
  console.log('✅ CURSOR_API_KEY가 설정되었습니다.');
} else {
  console.log('ℹ️ CURSOR_API_KEY가 설정되지 않았습니다. (선택사항)');
}

// 환경 변수 설정 (기본값 포함)
const workDir = process.env.WORK_DIR || 'G:\\repos\\ML';
const outputFile = process.env.OUTPUT_FILE || 'cursor-agent-output.txt';
const LOG_LEVEL = process.env.LOG_LEVEL || 'INFO'; // DEBUG, INFO, WARN, ERROR

/**
 * 구조화된 로깅 함수
 * @param {string} level - 로그 레벨 (DEBUG, INFO, WARN, ERROR)
 * @param {string} message - 로그 메시지
 * @param {any} data - 추가 데이터 (선택)
 */
function log(level, message, data = null) {
  const levels = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };
  const currentLevel = levels[LOG_LEVEL] || 1;
  if (levels[level] >= currentLevel) {
    const timestamp = new Date().toISOString();
    if (data) {
      console.log(`[${timestamp}] [${level}] ${message}`, data);
    } else {
      console.log(`[${timestamp}] [${level}] ${message}`);
    }
  }
}

/**
 * 파일 존재 확인 및 읽기 헬퍼 함수 (재시도 + 폴링)
 * 파일 크기를 확인하여 빈 파일인 경우 추가 대기 후 재시도
 * @param {string} filePath - 읽을 파일 경로
 * @param {number} maxWaitTime - 최대 대기 시간 (ms, 기본값: 5000)
 * @param {number} retryDelay - 재시도 간격 (ms, 기본값: 100)
 * @param {number} emptyFileWaitTime - 빈 파일 발견 시 추가 대기 시간 (ms, 기본값: 2000)
 * @returns {Promise<string>} 파일 내용
 */
async function waitForFileAndRead(filePath, maxWaitTime = 5000, retryDelay = 100, emptyFileWaitTime = 2000) {
  const startTime = Date.now();
  let lastError = null;
  let emptyFileRetryCount = 0;
  const maxEmptyFileRetries = 3;
  
  while (Date.now() - startTime < maxWaitTime) {
    try {
      await fs.access(filePath);
      
      // 파일 크기 확인
      const stats = await fs.stat(filePath);
      const fileSize = stats.size;
      log('DEBUG', `파일 존재 확인: ${filePath}`, { fileSize, waitTime: Date.now() - startTime });
      
      // 파일이 비어있으면 추가 대기 후 재시도
      if (fileSize === 0) {
        emptyFileRetryCount++;
        log('DEBUG', `빈 파일 발견 (${emptyFileRetryCount}/${maxEmptyFileRetries})`, { filePath, waitTime: Date.now() - startTime });
        
        if (emptyFileRetryCount <= maxEmptyFileRetries) {
          // 빈 파일일 때는 더 긴 대기 시간
          await new Promise(resolve => setTimeout(resolve, emptyFileWaitTime));
          continue;
        } else {
          // 최대 재시도 횟수 초과
          log('WARN', `파일이 계속 비어있음: ${filePath}`, { retries: emptyFileRetryCount });
          throw new Error(`파일이 비어있습니다: ${filePath} (${emptyFileRetryCount}회 재시도 후에도 비어있음)`);
        }
      }
      
      // 파일이 존재하고 크기가 0이 아니면 읽기 (쓰기 완료 대기)
      await new Promise(resolve => setTimeout(resolve, 200));
      const content = await fs.readFile(filePath, 'utf-8');
      log('DEBUG', `파일 읽기 성공: ${filePath}`, { 
        fileSize, 
        contentLength: content.length,
        waitTime: Date.now() - startTime 
      });
      return content;
    } catch (error) {
      lastError = error;
      if (error.code !== 'ENOENT' && !error.message.includes('비어있습니다')) {
        // 파일 존재 외의 오류는 즉시 throw
        log('ERROR', `파일 읽기 오류: ${filePath}`, error);
        throw error;
      }
      
      // 파일이 없거나 비어있으면 짧은 대기 후 재시도
      await new Promise(resolve => setTimeout(resolve, retryDelay));
    }
  }
  
  // 타임아웃 발생
  const error = new Error(`파일이 ${maxWaitTime}ms 내에 생성되지 않았습니다: ${filePath}`);
  log('ERROR', error.message, { lastError: lastError?.message });
  throw error;
}

/**
 * 메시지에서 타임아웃 설정을 파싱합니다.
 * 형식: "timeout:XXX 메시지 내용" 또는 "메시지 내용"
 * @param {string} message - 원본 메시지
 * @returns {{timeout: number, cleanMessage: string}} 타임아웃(ms)과 타임아웃 제거된 메시지
 */
/**
 * 프롬프트 길이에 따라 타임아웃을 동적으로 계산합니다.
 * @param {string} prompt - 프롬프트 텍스트
 * @param {number} baseTimeout - 기본 타임아웃 (ms)
 * @returns {number} 계산된 타임아웃 (ms)
 */
function calculateTimeoutFromPrompt(prompt, baseTimeout = 120000) {
  const promptLength = prompt.length;
  // 프롬프트 길이에 따라 타임아웃 증가
  // 기본 타임아웃: 2분 (120000ms)
  // 1000자당 60초 추가, 최소 기본값, 최대 30분
  const additionalTimeout = Math.floor(promptLength / 1000) * 60000;
  const calculatedTimeout = baseTimeout + additionalTimeout;
  const finalTimeout = Math.max(baseTimeout, Math.min(calculatedTimeout, 1800000)); // 최대 30분
  log('DEBUG', '타임아웃 계산', { promptLength, baseTimeout, additionalTimeout, finalTimeout });
  return finalTimeout;
}

/**
 * 터미널 출력에서 ANSI escape sequences, 프롬프트, 명령어 라인을 제거하고
 * cursor-agent의 실제 출력만 추출합니다.
 * @param {string} rawOutput - 원본 터미널 출력
 * @returns {string} 정제된 출력
 */
function cleanTerminalOutput(rawOutput) {
  if (!rawOutput || !rawOutput.trim()) {
    return '';
  }
  
  let cleaned = rawOutput;
  
  // 1. ANSI escape sequences 제거
  cleaned = cleaned.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, ''); // 일반 ANSI sequences
  cleaned = cleaned.replace(/\x1b\[[?0-9;]*[hl]/g, ''); // 특수 제어 sequences
  cleaned = cleaned.replace(/\x1b\[[0-9]+;[0-9]+H/g, ''); // 커서 위치 제어
  cleaned = cleaned.replace(/\x1b\[[0-9]+m/g, ''); // 색상 제어
  
  // 2. 터미널 제어 문자 제거
  cleaned = cleaned.replace(/\x1b/g, ''); // ESC 문자
  cleaned = cleaned.replace(/\r/g, ''); // Carriage return
  
  // 3. 명령어 라인 제거 (cd /mnt/g/repos/ML && cursor-agent ...)
  // 여러 패턴으로 명령어 라인 제거
  cleaned = cleaned.replace(/^.*cd\s+\/mnt\/g\/repos\/ML.*$/gm, '');
  cleaned = cleaned.replace(/^.*cursor-agent.*cursor-agent-output\.txt.*$/gm, '');
  cleaned = cleaned.replace(/^.*\/home\/dongjukim\/\.local\/bin\/cursor-agent.*$/gm, '');
  cleaned = cleaned.replace(/^.*\.local\/bin\/cursor-agent.*$/gm, '');
  cleaned = cleaned.replace(/^.*cursor-agent.*2>&1.*$/gm, '');
  cleaned = cleaned.replace(/^.*>.*cursor-agent-output\.txt.*$/gm, '');
  
  // 4. 프롬프트 라인 제거 (> 로 시작하는 라인, 여러 패턴)
  cleaned = cleaned.replace(/^>\s+.*$/gm, '');
  cleaned = cleaned.replace(/^>\s*$/gm, ''); // 빈 프롬프트 라인
  
  // 5. 프롬프트 패턴 제거 ([숫자;숫자H] 패턴 포함 라인)
  cleaned = cleaned.replace(/^\[[0-9]+;[0-9]+H.*$/gm, '');
  
  // 6. 이전 요청 프롬프트 내용 제거 (도메인 프롬프트 접두사 제거)
  // 간소화된 프롬프트 패턴도 제거
  cleaned = cleaned.replace(/^.*당신은 이차전지.*?관점에서 접근해주세요.*$/gm, '');
  cleaned = cleaned.replace(/^.*이차전지 AI 연구 전문가입니다.*이차전지.*ML.*DL 관점.*$/gm, '');
  cleaned = cleaned.replace(/^.*다음 분야에 대한 깊은 전문성.*$/gm, '');
  cleaned = cleaned.replace(/^.*이차전지.*리튬이온.*리튬폴리머.*$/gm, '');
  cleaned = cleaned.replace(/^.*머신러닝.*ML.*딥러닝.*DL.*$/gm, '');
  cleaned = cleaned.replace(/^.*Agentic AI.*AI Agent.*$/gm, '');
  cleaned = cleaned.replace(/^.*모든 답변은 이차전지.*$/gm, '');
  
  // 7. "요청:" 또는 "다음을 반드시 포함해주세요:" 같은 프롬프트 지시사항 제거
  cleaned = cleaned.replace(/^.*요청:.*$/gm, '');
  cleaned = cleaned.replace(/^.*다음을 반드시 포함해주세요:.*$/gm, '');
  cleaned = cleaned.replace(/^.*\*\*중요.*환각 방지 규칙.*$/gm, '');
  cleaned = cleaned.replace(/^.*중요:.*확실하지 않은 정보.*$/gm, '');
  cleaned = cleaned.replace(/^.*확실하지 않은 정보는 절대 작성하지 마세요.*$/gm, '');
  
  // 8. 프롬프트 시작 부분 감지 및 제거 (출력의 처음 부분에 프롬프트가 있는 경우)
  // "이차전지 AI 연구 전문가" 또는 "당신은 이차전지"로 시작하는 경우
  const promptStartPatterns = [
    /^이차전지 AI 연구 전문가입니다.*?관점으로 답변해주세요\./,
    /^당신은 이차전지.*?관점에서 접근해주세요\./,
    /^배터리\(battery\) 관련.*?분석해주세요\./
  ];
  
  for (const pattern of promptStartPatterns) {
    if (pattern.test(cleaned)) {
      // 프롬프트 시작 부분을 찾아서 제거
      cleaned = cleaned.replace(pattern, '').trim();
      // "요청:" 또는 실제 응답 시작 부분까지 제거
      const requestIndex = cleaned.indexOf('요청:');
      if (requestIndex !== -1) {
        cleaned = cleaned.substring(requestIndex + '요청:'.length).trim();
      }
      break;
    }
  }
  
  // 8. "To run a command as administrator" 같은 시스템 메시지 제거
  cleaned = cleaned.replace(/^.*To run a command as administrator.*$/gm, '');
  cleaned = cleaned.replace(/^.*See "man sudo_root".*$/gm, '');
  
  // 9. 빈 라인 정리 (3개 이상 연속된 빈 라인을 2개로)
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n');
  
  // 10. 앞뒤 공백 제거
  cleaned = cleaned.trim();
  
  // 11. 마지막으로 명령어나 프롬프트가 남아있는지 확인하고 제거
  // 라인별로 확인하여 명령어/프롬프트 패턴이 있으면 제거
  const lines = cleaned.split('\n');
  const filteredLines = lines.filter(line => {
    const trimmedLine = line.trim();
    // 빈 라인은 유지
    if (trimmedLine === '') return true;
    // 명령어 패턴 제거
    if (/cd\s+\/mnt|cursor-agent|\.local\/bin/.test(trimmedLine)) return false;
    // 프롬프트 패턴 제거
    if (/^>/.test(trimmedLine)) return false;
    // 도메인 프롬프트 패턴 제거 (간소화된 버전 포함)
    if (/당신은 이차전지|이차전지 AI 연구 전문가|다음 분야에 대한|모든 답변은 이차전지|이차전지.*ML.*DL 관점/.test(trimmedLine)) return false;
    // 시스템 메시지 제거
    if (/To run a command|See "man/.test(trimmedLine)) return false;
    return true;
  });
  
  cleaned = filteredLines.join('\n').trim();
  
  return cleaned;
}

function parseTimeoutFromMessage(message) {
  const match = message.match(/timeout:(\d+)/i);
  if (match) {
    const seconds = parseInt(match[1], 10);
    // 최소 10초, 최대 30분 (1800초)
    const timeoutMs = Math.max(10000, Math.min(seconds * 1000, 1800000));
    const cleanMessage = message.replace(/timeout:\d+\s*/i, '').trim();
    log('DEBUG', '타임아웃 파싱 성공', { seconds, timeoutMs, originalMessage: message.substring(0, 100) });
    return { timeout: timeoutMs, cleanMessage };
  }
  // 기본값: 2분 (120000ms) - 프롬프트 길이에 따라 동적으로 조정됨
  return { timeout: 120000, cleanMessage: message };
}

/**
 * Slack 스레드에서 대화 히스토리를 가져옵니다.
 * @param {string} channelId - 채널 ID
 * @param {string} threadTs - 스레드 타임스탬프
 * @returns {Promise<string>} 스레드의 대화 히스토리를 포함한 메시지
 */
async function getThreadHistoryAsText(channelId, threadTs) {
  try {
    const result = await app.client.conversations.replies({
      channel: channelId,
      ts: threadTs,
    });
    
    if (!result.messages || result.messages.length === 0) {
      return '';
    }
    
    // 현재 메시지 제외 (마지막 메시지는 현재 사용자 메시지)
    const previousMessages = result.messages.slice(0, -1);
    
    if (previousMessages.length === 0) {
      return '';
    }
    
    // 최근 10개 메시지만 포함 (토큰 제한 고려)
    const recentMessages = previousMessages.slice(-10);
    
    // 스레드의 이전 메시지들을 텍스트로 변환
    let historyText = '이전 대화 맥락:\n';
    for (const msg of recentMessages) {
      if (msg.text) {
        // 봇 메시지인지 사용자 메시지인지 구분
        if (msg.bot_id || msg.subtype === 'bot_message') {
          // 봇 응답 (우리가 보낸 응답도 포함될 수 있음)
          historyText += `Assistant: ${msg.text}\n`;
        } else {
          // 사용자 메시지
          historyText += `사용자: ${msg.text}\n`;
        }
      }
    }
    historyText += '\n';
    
    return historyText;
  } catch (error) {
    console.error('Error fetching thread history:', error);
    return '';
  }
}

/**
 * 대화 맥락과 현재 메시지를 결합하여 프롬프트를 생성합니다.
 * @param {string} history - 이전 대화 히스토리
 * @param {string} currentMessage - 현재 메시지
 * @returns {string} 맥락이 포함된 프롬프트
 */
function buildContextualPrompt(history, currentMessage) {
  if (!history || history.trim() === '') {
    return currentMessage;
  }
  
  return `${history}\n---\n현재 요청:\n${currentMessage}`;
}

// 응답 포맷팅 함수
/**
 * cursor-agent 응답을 Slack 스레드로 포맷팅하여 전송합니다.
 * 긴 응답은 여러 메시지로 나눕니다.
 * @param {Object} client - Slack WebClient 인스턴스
 * @param {string} channelId - 채널 ID
 * @param {string} threadTs - 스레드 타임스탬프
 * @param {string} userMessage - 사용자가 입력한 메시지
 * @param {string} output - cursor-agent 출력
 * @param {string} [warning] - 경고 메시지 (선택)
 */
async function formatAndSendResponseToThread(client, channelId, threadTs, userMessage, output, warning) {
  const MAX_RETRIES = 3;
  
  // threadTs가 null이면 일반 메시지로 전송
  const messageOptions = threadTs ? { thread_ts: threadTs } : {};
  
  // 메시지 전송 헬퍼 함수 (재시도 포함)
  const sendMessageWithRetry = async (text, retryCount = 0) => {
    try {
      const result = await client.chat.postMessage({
        channel: channelId,
        ...messageOptions,
        text: text
      });
      
      if (result.ok) {
        log('DEBUG', 'Slack 메시지 전송 성공', { channelId, threadTs, textLength: text.length });
        return true;
      } else {
        log('WARN', 'Slack 메시지 전송 실패 (result.ok = false)', { channelId, threadTs, error: result.error });
        throw new Error(result.error || 'Unknown error');
      }
    } catch (error) {
      log('ERROR', 'Slack 메시지 전송 오류', { error: error.message, retryCount });
      
      if (retryCount < MAX_RETRIES) {
        log('INFO', `Slack 메시지 전송 재시도: ${retryCount + 1}/${MAX_RETRIES}`);
        await new Promise(resolve => setTimeout(resolve, 1000 * (retryCount + 1))); // 지수 백오프
        return await sendMessageWithRetry(text, retryCount + 1);
      } else {
        log('ERROR', 'Slack 메시지 전송 최종 실패', { channelId, threadTs, retries: MAX_RETRIES });
        throw error;
      }
    }
  };
  
  if (!output) {
    try {
      await sendMessageWithRetry(`✅ 메시지가 처리되었습니다. (출력 없음)`);
      log('INFO', '출력 없음 메시지 전송 완료', { channelId, threadTs });
    } catch (error) {
      log('ERROR', '출력 없음 메시지 전송 실패', { error: error.message });
    }
    return;
  }

  // 응답이 긴 경우 슬랙 메시지 제한(3000자)을 고려하여 나누기
  const maxLength = 2800; // 여유를 두고 2800자로 설정
  const outputText = `\`\`\`${output}\`\`\``;
  
  try {
    if (outputText.length > maxLength) {
      let remaining = output;
      let messageIndex = 1;
      while (remaining.length > 0) {
        const chunk = remaining.substring(0, maxLength - 50); // 여유 공간
        remaining = remaining.substring(maxLength - 50);
        
        await sendMessageWithRetry(
          messageIndex === 1 ? `\`\`\`${chunk}\`\`\`` : `**계속 ${messageIndex}:**\n\`\`\`${chunk}\`\`\``
        );
        messageIndex++;
      }
      log('INFO', '긴 출력 메시지 전송 완료', { channelId, threadTs, messageCount: messageIndex - 1 });
    } else {
      await sendMessageWithRetry(outputText);
      log('INFO', '출력 메시지 전송 완료', { channelId, threadTs, outputLength: output.length });
    }
    
    // 경고가 있는 경우 추가 메시지
    if (warning) {
      await sendMessageWithRetry(`⚠️ 경고:\n\`\`\`${warning}\`\`\``);
      log('INFO', '경고 메시지 전송 완료', { channelId, threadTs });
    }
  } catch (error) {
    log('ERROR', '출력 메시지 전송 최종 실패', { error: error.message, channelId, threadTs });
    // 최종 실패 시에도 에러 메시지 전송 시도
    try {
      await client.chat.postMessage({
        channel: channelId,
        thread_ts: threadTs,
        text: `❌ 메시지 전송 중 오류가 발생했습니다: ${error.message}`
      });
    } catch (finalError) {
      log('ERROR', '에러 메시지 전송도 실패', { error: finalError.message });
    }
  }
}

/**
 * cursor-agent 응답을 Slack 메시지로 포맷팅합니다. (기존 메시지 핸들러용)
 * 대화 형식으로 사용자 메시지와 응답을 함께 표시합니다.
 * 긴 응답은 여러 메시지로 나눕니다.
 * @param {Function} say - Slack say 함수
 * @param {string} userMessage - 사용자가 입력한 메시지
 * @param {string} output - cursor-agent 출력
 * @param {string} [warning] - 경고 메시지 (선택)
 * @param {string} [threadTs] - 스레드 타임스탬프 (선택, 있으면 스레드에 응답)
 */
async function formatAndSendResponse(say, userMessage, output, warning, threadTs) {
  // 스레드 응답 옵션
  const sayOptions = threadTs ? { thread_ts: threadTs } : {};
  
  if (!output) {
    await say({ text: `✅ 메시지가 처리되었습니다. (출력 없음)`, ...sayOptions });
    return;
  }

  // 입력 프롬프트는 표시하지 않고 출력만 표시
  const outputText = `\`\`\`${output}\`\`\``;

  // 응답이 긴 경우 슬랙 메시지 제한(3000자)을 고려하여 나누기
  const maxLength = 2800; // 여유를 두고 2800자로 설정
  if (outputText.length > maxLength) {
    let remaining = output;
    let messageIndex = 1;
    while (remaining.length > 0) {
      const chunk = remaining.substring(0, maxLength - 50); // 여유 공간
      remaining = remaining.substring(maxLength - 50);
      
      if (messageIndex === 1) {
        await say({ text: `\`\`\`${chunk}\`\`\``, ...sayOptions });
      } else {
        await say({ text: `**계속 ${messageIndex}:**\n\`\`\`${chunk}\`\`\``, ...sayOptions });
      }
      messageIndex++;
    }
  } else {
    await say({ text: outputText, ...sayOptions });
  }
  
  // 경고가 있는 경우 추가 메시지
  if (warning) {
    await say({ text: `⚠️ 경고:\n\`\`\`${warning}\`\`\``, ...sayOptions });
  }
}

// cursor-agent 실행 함수 (WSL CLI 비동기 방식)
/**
 * WSL을 통해 cursor-agent를 비동기로 실행하고 결과를 반환합니다.
 * node-pty를 사용하여 interactive terminal 환경을 제공합니다.
 * 재시도 로직 포함 (최대 2회 재시도)
 * @param {string} message - cursor-agent에 전달할 메시지 (히스토리 포함 가능)
 * @param {number} timeout - 타임아웃 시간 (ms, 기본값: 60000 = 1분)
 * @param {number} retryCount - 현재 재시도 횟수 (내부 사용)
 * @returns {Promise<{success: boolean, output: string, error?: string}>} 실행 결과
 */
async function executeCursorAgent(message, timeout = 60000, retryCount = 0) {
  const MAX_RETRIES = 2;
  
  return new Promise((resolve) => {
    try {
      // 메시지가 비어있으면 에러 반환
      if (!message || !message.trim()) {
        log('WARN', '빈 메시지로 cursor-agent 실행 시도');
        resolve({
          success: false,
          output: '',
          error: '메시지가 비어있습니다.'
        });
        return;
      }

      const startTime = Date.now();
      log('INFO', 'cursor-agent 실행 시작', { retryCount, timeout, messageLength: message.length, messagePreview: message.substring(0, 100) });

      // 출력 파일 경로 (환경 변수 사용)
      const outputFilePath = path.join(workDir, outputFile);
      const wslOutputFile = outputFile; // WSL 내부에서 사용할 파일명
      
      log('DEBUG', '출력 파일 경로 설정', { 
        windowsPath: outputFilePath, 
        wslPath: `/mnt/g/repos/ML/${wslOutputFile}`,
        workDir,
        outputFile 
      });

      // 메시지 이스케이프 (bash -c에서 안전하게 처리)
      const escapedMessage = message.trim().replace(/'/g, "'\"'\"'");
      
      // 기존 출력 파일 삭제 (이전 실행 결과 제거) - 비동기 처리
      fs.unlink(outputFilePath).catch(() => {}).then(() => {
        log('DEBUG', '기존 출력 파일 삭제 시도', { filePath: outputFilePath });
      }).catch((unlinkError) => {
        log('DEBUG', '기존 출력 파일 삭제 실패 (무시)', { error: unlinkError.message });
      });
      
      // node-pty를 사용하여 WSL bash를 interactive terminal로 실행
      // PTY를 통해 cursor-agent가 interactive terminal로 인식하도록 함
      log('DEBUG', 'PTY를 사용하여 WSL bash 실행', { message: escapedMessage });
      
      // Windows에서 wsl.exe 전체 경로 사용 (node-pty가 PATH를 제대로 찾지 못할 수 있음)
      const wslPath = process.platform === 'win32' 
        ? 'C:\\WINDOWS\\system32\\wsl.exe'
        : 'wsl';
      
      log('DEBUG', 'WSL 경로 설정', { wslPath, platform: process.platform });
      
      // WSL bash를 PTY로 실행
      const shell = pty.spawn(wslPath, ['bash'], {
        name: 'xterm-color',
        cols: 80,
        rows: 30,
        cwd: workDir,
        env: process.env
      });
      
      log('DEBUG', 'PTY 프로세스 시작', { pid: shell.pid });
      
      let outputBuffer = '';
      let fileWatcher = null;
      let fileMonitorInterval = null; // 폴백용
      let lastFileSize = 0;
      let stableFileSizeCount = 0;
      let fileReadResolved = false; // 파일 읽기가 완료되었는지 추적
      const STABLE_SIZE_THRESHOLD = 3; // 파일 크기가 3번 연속 같으면 완성으로 간주
      
      // 파일 읽기 및 처리 함수 (공통 로직)
      const processFileContent = async () => {
        if (fileReadResolved) {
          return;
        }
        
        try {
          const stats = await fs.stat(outputFilePath).catch(() => null);
          if (!stats) {
            log('DEBUG', '파일 아직 생성되지 않음', { filePath: outputFilePath });
            return;
          }
          
          const currentSize = stats.size;
          log('DEBUG', '파일 크기 확인', { currentSize, lastFileSize, stableCount: stableFileSizeCount });
          
          if (currentSize === lastFileSize && currentSize > 0) {
            // 파일 크기가 변하지 않음
            stableFileSizeCount++;
            if (stableFileSizeCount >= STABLE_SIZE_THRESHOLD) {
              // 파일 크기가 안정화됨 - 파일 읽기 시도
              log('INFO', '파일 크기 안정화됨, 파일 읽기 시작', { fileSize: currentSize, stableCount: stableFileSizeCount });
              
              // 모니터링 중지
              if (fileWatcher) {
                fileWatcher.close();
                fileWatcher = null;
              }
              if (fileMonitorInterval) {
                clearInterval(fileMonitorInterval);
                fileMonitorInterval = null;
              }
              
              fileReadResolved = true;
              
              try {
                // 추가 대기 (파일 쓰기 완료 보장)
                await new Promise(resolve => setTimeout(resolve, 500));
                const outputText = await fs.readFile(outputFilePath, 'utf-8');
                // 터미널 출력 정제 (ANSI sequences, 프롬프트, 명령어 라인 제거)
                const cleanedOutput = cleanTerminalOutput(outputText);
                
                if (cleanedOutput.length > 0) {
                  log('INFO', '파일 모니터링을 통해 출력 읽기 성공', { 
                    originalLength: outputText.length, 
                    cleanedLength: cleanedOutput.length 
                  });
                  
                  // 에러 체크 및 resolve (정제된 출력 사용)
                  if (cleanedOutput.toLowerCase().includes('login') ||
                      cleanedOutput.toLowerCase().includes('authentication') ||
                      cleanedOutput.toLowerCase().includes('unauthorized')) {
                    resolve({
                      success: false,
                      output: '',
                      error: `인증이 필요합니다. WSL에서 cursor-agent에 로그인하세요.\n\`\`\`${cleanedOutput.substring(0, 500)}\`\`\``
                    });
                    return;
                  }
                  
                  if (cleanedOutput.toLowerCase().includes('command not found') ||
                      cleanedOutput.toLowerCase().includes('cursor-agent: command not found')) {
                    resolve({
                      success: false,
                      output: '',
                      error: `cursor-agent 명령어를 찾을 수 없습니다.\n\`\`\`${cleanedOutput.substring(0, 500)}\`\`\``
                    });
                    return;
                  }
                  
                  // 성공적으로 읽었으므로 shell 종료
                  try {
                    shell.kill();
                  } catch (killError) {
                    log('DEBUG', 'Shell 종료 시도 (이미 종료됨)', { error: killError.message });
                  }
                  
                  resolve({
                    success: true,
                    output: cleanedOutput,
                    error: undefined
                  });
                  return;
                } else {
                  log('WARN', '파일이 비어있음', { fileSize: currentSize });
                  fileReadResolved = false; // 다시 모니터링 계속
                }
              } catch (readError) {
                log('ERROR', '파일 읽기 실패', { error: readError.message });
                fileReadResolved = false; // 다시 모니터링 계속
              }
            }
          } else {
            // 파일 크기가 변함 - 다시 카운트 리셋
            lastFileSize = currentSize;
            stableFileSizeCount = 0;
            log('DEBUG', '파일 크기 변경 감지', { newSize: currentSize });
          }
        } catch (error) {
          log('DEBUG', '파일 처리 오류 (무시)', { error: error.message });
        }
      };
      
      // fs.watch를 사용한 실시간 파일 모니터링
      try {
        fileWatcher = fsSync.watch(outputFilePath, async (eventType, filename) => {
          if (fileReadResolved) {
            return;
          }
          
          if (eventType === 'change') {
            log('DEBUG', '파일 변경 감지 (fs.watch)', { filename });
            await processFileContent();
          }
        });
        
        log('DEBUG', 'fs.watch 파일 모니터링 시작', { filePath: outputFilePath });
      } catch (watchError) {
        log('WARN', 'fs.watch 실패, 폴백으로 setInterval 사용', { error: watchError.message });
        // 폴백: setInterval 사용
        fileMonitorInterval = setInterval(processFileContent, 300);
        log('DEBUG', '폴백 파일 모니터링 시작 (setInterval)', { filePath: outputFilePath, interval: 300 });
      }
      
      // PTY 출력 수집
      shell.onData((data) => {
        outputBuffer += data;
        log('DEBUG', 'PTY 데이터 수신', { dataLength: data.length, totalLength: outputBuffer.length });
      });
      
      // 프로세스 종료 처리
      shell.onExit(({ exitCode, signal }) => {
        const executionTime = Date.now() - startTime;
        log('INFO', `PTY 프로세스 종료`, { executionTime, exitCode, signal, retryCount, fileReadResolved });
        
        // 파일 모니터링 중지
        if (fileMonitorInterval) {
          clearInterval(fileMonitorInterval);
          fileMonitorInterval = null;
        }
        
        // 이미 파일을 읽었으면 종료
        if (fileReadResolved) {
          log('DEBUG', '파일 이미 읽음, 종료 처리 생략');
          return;
        }
        
        // 파일에서 결과 읽기 (재시도 + 폴링 사용) - 프로세스 종료 후 최종 시도
        (async () => {
          let outputText = '';
          try {
            // 프로세스가 종료되었으므로 파일이 완성되었을 가능성이 높음
            // 추가 대기 후 읽기
            await new Promise(resolve => setTimeout(resolve, 1000));
            const rawOutput = await waitForFileAndRead(outputFilePath, 5000, 200);
            // 터미널 출력 정제 (ANSI sequences, 프롬프트, 명령어 라인 제거)
            outputText = cleanTerminalOutput(rawOutput);
            log('DEBUG', 'cursor-agent 출력 읽기 성공 (PTY)', { 
              originalLength: rawOutput.length, 
              cleanedLength: outputText.length 
            });
          } catch (readError) {
            log('ERROR', '출력 파일 읽기 실패 (PTY)', { error: readError.message, retryCount, outputBufferLength: outputBuffer.length });
            
            // PTY 버퍼에 데이터가 있으면 사용 (정제 적용)
            if (outputBuffer.trim().length > 0) {
              log('INFO', 'PTY 버퍼에서 출력 사용', { bufferLength: outputBuffer.length });
              outputText = cleanTerminalOutput(outputBuffer);
            } else {
              // 재시도 가능한 경우 재시도
              if (retryCount < MAX_RETRIES && (readError.message.includes('생성되지 않았습니다') || readError.code === 'ENOENT')) {
                log('INFO', `재시도 시도: ${retryCount + 1}/${MAX_RETRIES}`);
                const retryResult = await executeCursorAgent(message, timeout, retryCount + 1);
                resolve(retryResult);
                return;
              }
              
              resolve({
                success: false,
                output: '',
                error: `출력 파일을 읽을 수 없습니다: ${readError.message}`
              });
              return;
            }
          }
          
          // fileReadResolved가 false인 경우에만 처리 (이미 읽었으면 중복 처리 방지)
          if (fileReadResolved) {
            log('DEBUG', '이미 파일 읽기 완료, 중복 처리 방지');
            return;
          }
          
          fileReadResolved = true;

          if (outputText.length > 0) {
            log('DEBUG', 'cursor-agent 출력 미리보기 (PTY)', { preview: outputText.substring(0, 500) });
          }

          // 로그인 필요 오류 감지
          if (outputText.toLowerCase().includes('login') ||
              outputText.toLowerCase().includes('authentication') ||
              outputText.toLowerCase().includes('unauthorized')) {
            log('WARN', 'cursor-agent 인증 필요 감지 (PTY)');
            resolve({
              success: false,
              output: '',
              error: `인증이 필요합니다. WSL에서 cursor-agent에 로그인하세요.\n\`\`\`${outputText.substring(0, 500)}\`\`\``
            });
            return;
          }

          // command not found 오류 감지
          if (outputText.toLowerCase().includes('command not found') ||
              outputText.toLowerCase().includes('cursor-agent: command not found')) {
            log('ERROR', 'cursor-agent 명령어를 찾을 수 없음 (PTY)');
            resolve({
              success: false,
              output: '',
              error: `cursor-agent 명령어를 찾을 수 없습니다. WSL에서 cursor-agent가 설치되어 있고 PATH에 포함되어 있는지 확인하세요.\n\`\`\`${outputText.substring(0, 500)}\`\`\``
            });
            return;
          }

          // 출력이 있으면 성공으로 처리
          if (outputText) {
            log('INFO', 'cursor-agent 실행 성공 (PTY)', { outputLength: outputText.length });
            resolve({
              success: true,
              output: outputText,
              error: undefined
            });
          } else {
            log('WARN', 'cursor-agent가 출력을 생성하지 않음 (PTY)');
            
            // 재시도 가능한 경우 재시도
            if (retryCount < MAX_RETRIES) {
              log('INFO', `재시도 시도: ${retryCount + 1}/${MAX_RETRIES}`);
              const retryResult = await executeCursorAgent(message, retryCount + 1);
              resolve(retryResult);
              return;
            }
            
            resolve({
              success: false,
              output: '',
              error: 'cursor-agent가 출력을 생성하지 않았습니다.'
            });
          }
        })();
      });
      
      // 명령어 실행: 디렉토리 이동 후 cursor-agent 실행 (파일로 출력)
      const fullCommand = `cd /mnt/g/repos/ML && /home/dongjukim/.local/bin/cursor-agent '${escapedMessage}' > ${wslOutputFile} 2>&1\n`;
      log('DEBUG', 'PTY에 명령어 전송', { command: fullCommand.substring(0, 200) });
      
      // 명령어 전송 (Enter 키 포함)
      shell.write(fullCommand);
      
      // 프로세스 타임아웃 설정 (파라미터로 받은 timeout 사용)
      let processTimeout = null;
      processTimeout = setTimeout(() => {
        log('WARN', 'PTY 프로세스 타임아웃 발생, 프로세스 종료 시도', { pid: shell.pid, timeout });
        try {
          shell.kill();
        } catch (killError) {
          log('ERROR', 'PTY 프로세스 종료 실패', { error: killError.message });
        }
      }, timeout);
      
      // 프로세스 종료 시 타임아웃 클리어
      shell.onExit(() => {
        if (processTimeout) {
          clearTimeout(processTimeout);
        }
      });

    } catch (error) {
      log('ERROR', 'executeCursorAgent 예상치 못한 오류', { error: error.message, retryCount });
      
      // 재시도 가능한 경우 재시도
      if (retryCount < MAX_RETRIES) {
        log('INFO', `재시도 시도: ${retryCount + 1}/${MAX_RETRIES}`);
        (async () => {
          try {
            const retryResult = await executeCursorAgent(message, retryCount + 1);
            resolve(retryResult);
          } catch (retryError) {
            resolve({
              success: false,
              output: '',
              error: `예상치 못한 오류 (재시도 실패): ${retryError.message}`
            });
          }
        })();
        return;
      }
      
      resolve({
        success: false,
        output: '',
        error: `예상치 못한 오류: ${error.message}`
      });
    }
  });
}

// 배터리 AI 모델 개발 워크플로우용 프롬프트 생성 함수들
/**
 * 도메인 방향성 프롬프트 접두사 생성
 * 이차전지 + AI + ML + DL + Agentic AI + AI Agent 방향성을 명시
 */
function getDomainFocusPrefix() {
  return `배터리 AI ML 에이전틱 AI의 전문가입니다. 

중요: Linear 이슈 관리, Git 관리, 프로젝트 관리 등의 작업은 수행하지 않습니다. 오직 배터리 AI 모델 개발에만 집중합니다.

배터리 + AI + ML + DL + 에이전틱 AI 관점으로 답변합니다.\n\n`;
}

/**
 * 모델 검색 프롬프트 생성
 */
function buildSearchPrompt(query) {
  return `${getDomainFocusPrefix()}배터리 관련 AI/ML 모델, 논문, 데이터셋 검색 및 분석.

요청: ${query}

포함사항:
- 논문/모델 제목, 저자, 출처(URL 필수)
- 아키텍처 및 주요 특징
- 사용 데이터셋 정보
- 성능 지표(가능한 경우)
- 코드/구현체 공개 여부

${getAntiHallucinationSuffix('search')}`;
}

/**
 * 모델 설계 프롬프트 생성 (주석처리 - 가능성 검토로 대체)
 */
/*
function buildDesignPrompt(requirements) {
  return `${getDomainFocusPrefix()}배터리 AI 모델 설계.

요구사항: ${requirements}

포함사항:
- 모델 아키텍처
- 입력/출력 구조
- 주요 하이퍼파라미터
- 구현 가능한 수준으로 설계

${getAntiHallucinationSuffix('search')}`;
}
*/

/**
 * 데이터 다운로드 프롬프트 생성 (주석처리)
 */
/*
function buildDownloadPrompt(datasetInfo) {
  return `${getDomainFocusPrefix()}배터리 데이터셋 다운로드 및 검증.

데이터셋: ${datasetInfo}

포함사항:
- 다운로드 URL
- 데이터 구조 및 형식
- 검증 결과
- 사용 방법

실제 URL 확인 및 파일 존재 검증 필수.
${getAntiHallucinationSuffix('search')}`;
}
*/

/**
 * 모델 개발 프롬프트 생성
 */
function buildDevelopPrompt(designInfo) {
  return `${getDomainFocusPrefix()}배터리 AI 모델 개발(코드 작성).

설계 정보: ${designInfo}

포함사항:
- 실행 가능한 코드
- import 문 및 의존성
- 파일 경로 및 이름 명시

${getAntiHallucinationSuffix('develop')}`;
}

/**
 * 모델 학습 프롬프트 생성
 */
function buildTrainPrompt(modelInfo, trainingConfig) {
  return `${getDomainFocusPrefix()}배터리 AI 모델 학습.

모델 정보: ${modelInfo}

포함사항:
- 학습 설정
- 학습 진행 상황
- 실제 학습 결과 수치

${getAntiHallucinationSuffix('train')}`;
}

/**
 * 모델 테스트 프롬프트 생성
 */
function buildTestPrompt(modelInfo, testConfig) {
  return `${getDomainFocusPrefix()}배터리 AI 모델 테스트 및 평가.

모델 정보: ${modelInfo}

포함사항:
- 테스트 설정
- 성능 지표(RMSE, MAE, R² 등)
- 실제 계산된 지표만 보고

${getAntiHallucinationSuffix('test')}`;
}

/**
 * 선행 연구 분석 프롬프트 생성
 */
function buildAnalyzeLiteraturePrompt(query) {
  return `${getDomainFocusPrefix()}배터리 관련 선행 연구 분석.

요청: ${query}

포함사항:
- 논문 제목, 저자, 출처(URL 필수, DOI 가능한 경우)
- 핵심 내용 요약
- 연구 방법론 및 접근 방식
- 주요 결과 및 성능 지표
- 한계점 및 개선 가능성
- 우리 연구와의 연관성

${getAntiHallucinationSuffix('literature')}`;
}

/**
 * 문제 정의 프롬프트 생성 (주석처리)
 */
/*
function buildDefineProblemPrompt(problemDescription) {
  return `${getDomainFocusPrefix()}배터리 AI 연구 문제 정의 및 명확화.

문제 설명: ${problemDescription}

포함사항:
- 문제 정의
- 목표 및 성공 기준
- 측정 가능한 지표
- 명확하고 구체적으로 작성

${getAntiHallucinationSuffix('search')}`;
}
*/

/**
 * 특허 분석 프롬프트 생성 (주석처리)
 */
/*
function buildAnalyzePatentPrompt(patentInfo) {
  return `${getDomainFocusPrefix()}배터리 관련 특허 분석.

특허 정보: ${patentInfo}

포함사항:
- 특허 번호, 출원인
- 핵심 기술 내용
- 기술적 특징
- 우리 연구와의 차별점

${getAntiHallucinationSuffix('patent')}`;
}
*/

/**
 * 아이디어 제안 프롬프트 생성 (주석처리)
 */
/*
function buildSuggestIdeasPrompt(context) {
  return `${getDomainFocusPrefix()}배터리 AI 연구 아이디어 제안.

맥락: ${context}

포함사항:
- 연구 아이디어
- 실현 가능성
- 기존 연구와의 차별점
- 구현 방법

${getAntiHallucinationSuffix('search')}`;
}
*/

/**
 * 신뢰성 검증 프롬프트 생성 (주석처리)
 */
/*
function buildVerifyReliabilityPrompt(targetInfo) {
  return `${getDomainFocusPrefix()}배터리 AI 모델 또는 연구 결과의 신뢰성 검증.

검증 대상: ${targetInfo}

포함사항:
- 검증 방법론
- 검증 결과
- 객관적 데이터 기반

${getAntiHallucinationSuffix('search')}`;
}
*/

/**
 * 모델 검증 프롬프트 생성
 */
function buildValidateModelPrompt(modelInfo) {
  return `${getDomainFocusPrefix()}배터리 AI 모델 성능 및 정확도 검증.

모델 정보: ${modelInfo}

포함사항:
- 검증 방법
- 성능 지표
- 실제 성능 데이터
- 명확한 근거

${getAntiHallucinationSuffix('search')}`;
}

/**
 * 결과 검증 함수 (파일 존재 확인 등)
 */
async function verifyResult(output, expectedFiles = []) {
  const verification = {
    filesCreated: [],
    filesMissing: [],
    warnings: []
  };
  
  // 예상 파일들 확인
  for (const file of expectedFiles) {
    try {
      const fullPath = path.join(workDir, file);
      await fs.access(fullPath);
      verification.filesCreated.push(file);
      log('DEBUG', `파일 확인됨: ${file}`);
    } catch (error) {
      verification.filesMissing.push(file);
      log('WARN', `파일 누락: ${file}`);
    }
  }
  
  // 출력에서 파일 이름 추출 (기본적인 패턴 매칭)
  const filePattern = /(?:파일|file|생성|created?|저장|saved?)[\s:]+([^\s\n]+\.(?:py|json|csv|txt|pth|ckpt|h5|pkl))/gi;
  const matches = output.match(filePattern);
  if (matches) {
    for (const match of matches) {
      const fileName = match.split(/[\s:]+/).pop();
      if (fileName && !expectedFiles.includes(fileName)) {
        try {
          const fullPath = path.join(workDir, fileName);
          await fs.access(fullPath);
          verification.filesCreated.push(fileName);
          log('DEBUG', `출력에서 발견된 파일 확인됨: ${fileName}`);
        } catch (error) {
          verification.warnings.push(`파일 "${fileName}"이(가) 생성되었다고 하지만 실제로는 존재하지 않습니다.`);
          log('WARN', `출력에서 발견된 파일이 실제로 존재하지 않음: ${fileName}`);
        }
      }
    }
  }
  
  return verification;
}

/**
 * 환각 방지 강화 프롬프트 접미사
 */
function getAntiHallucinationSuffix(taskType) {
  const baseRule = `\n확실하지 않으면 "확인 필요" 명시. 출처(URL, 논문 제목, 저자) 반드시 명시.`;
  
  const taskSpecific = {
    search: ` 출처 반드시 명시.`,
    literature: ` 출처(URL, 제목, 저자) 반드시 명시.`,
    develop: ` 실제 실행 가능한 코드만 작성.`,
    train: ` 실제 수치만 보고.`,
    test: ` 실제 계산된 지표만 보고.`,
    patent: ` 특허 번호와 출원인 명시.`
  };
  
  return baseRule + (taskSpecific[taskType] || '');
}

// 슬래시 커맨드 핸들러 (/ml)
app.command('/ml', async ({ command, ack, respond, say }) => {
  try {
    // 커맨드 요청 확인
    await ack();

    const text = command.text || '';

  // 채널에 공개적으로 응답하기 위해 say() 사용
  if (text.toLowerCase().trim() === '안녕' || text.toLowerCase().trim() === 'hello' || text.toLowerCase().trim() === 'hi') {
    await say('안녕하세요! 👋');
  } else if (text.toLowerCase().trim() === '도움말' || text.toLowerCase().trim() === 'help') {
    await say('사용 가능한 명령어:\n- 안녕 / hello / hi\n- 도움말 / help\n- 시간 / time');
  } else if (text.toLowerCase().trim() === '시간' || text.toLowerCase().trim() === 'time') {
    const now = new Date();
    await say(`현재 시간: ${now.toLocaleString('ko-KR')}`);
  } else if (text.trim() === '') {
    await say('사용법: `/ml [명령어]`\n예: `/ml 안녕`, `/ml 도움말`, `/ml 시간`');
  } else {
    // 타임아웃 파싱
    const { timeout: baseTimeout, cleanMessage } = parseTimeoutFromMessage(text);
    // 도메인 프롬프트 추가
    const domainPrompt = getDomainFocusPrefix();
    const fullMessage = `${domainPrompt}${cleanMessage}`;
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(fullMessage, baseTimeout);
    const result = await executeCursorAgent(fullMessage, timeout);
    
    if (result.success) {
      await formatAndSendResponse(say, text, result.output, result.error);
    } else {
      await say(`❌ cursor-agent 실행 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``);
    }
  }
  } catch (error) {
    console.error('Error in /ml command:', error);
    try {
      await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
    } catch (respondError) {
      console.error('Error responding to command:', respondError);
    }
  }
});

// 메시지 이벤트 리스너
app.message(async ({ message, say }) => {
  try {
    // 봇 자신의 메시지는 무시
    if (message.subtype === 'bot_message' || !message.text) {
      return;
    }

    const userMessage = message.text.toLowerCase().trim();

  // 간단한 명령어 처리
  if (userMessage === '안녕' || userMessage === 'hello' || userMessage === 'hi') {
    await say('안녕하세요! 👋');
  } else if (userMessage === '도움말' || userMessage === 'help') {
    await say('사용 가능한 명령어:\n- 안녕 / hello / hi\n- 도움말 / help\n- 시간 / time\n\n또는 일반 메시지를 보내면 cursor-agent가 처리합니다.');
  } else if (userMessage === '시간' || userMessage === 'time') {
    const now = new Date();
    await say(`현재 시간: ${now.toLocaleString('ko-KR')}`);
  } else {
    // 일반 메시지를 cursor-agent에 전달
    let messageToSend = message.text;
    
    // 타임아웃 파싱
    const { timeout, cleanMessage: cleanText } = parseTimeoutFromMessage(message.text);
    
    // 스레드가 있으면 스레드 히스토리를 가져와서 포함
    if (message.thread_ts) {
      const threadHistory = await getThreadHistoryAsText(message.channel, message.thread_ts);
      if (threadHistory) {
        messageToSend = buildContextualPrompt(threadHistory, cleanText);
      } else {
        messageToSend = cleanText;
      }
    } else {
      messageToSend = cleanText;
    }
    
    // 도메인 프롬프트 추가
    const domainPrompt = getDomainFocusPrefix();
    const fullMessage = `${domainPrompt}${messageToSend}`;
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const calculatedTimeout = calculateTimeoutFromPrompt(fullMessage, timeout);
    const result = await executeCursorAgent(fullMessage, calculatedTimeout);
    
    if (result.success) {
      // 스레드에 응답하기 위해 thread_ts 전달 (있으면 스레드에, 없으면 채널에)
      await formatAndSendResponse(say, message.text, result.output, result.error, message.thread_ts);
    } else {
      const errorOptions = message.thread_ts ? { thread_ts: message.thread_ts } : {};
      await say({ text: `❌ cursor-agent 실행 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``, ...errorOptions });
    }
  }
  } catch (error) {
    console.error('Error in message handler:', error);
    try {
      await say(`❌ 오류가 발생했습니다: ${error.message}`);
    } catch (sayError) {
      console.error('Error sending error message:', sayError);
    }
  }
});

// 배터리 AI 모델 개발 워크플로우 슬래시 커맨드

// 모델 검색 커맨드 (/search)
app.command('/search', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const query = command.text || '';
    
    if (!query.trim()) {
      await respond({ text: '사용법: `/search [검색어]`\n예: `/search battery state of charge prediction`' });
      return;
    }
    
    // 타임아웃 파싱
    const { timeout: baseTimeout, cleanMessage: cleanQuery } = parseTimeoutFromMessage(query);
    const prompt = buildSearchPrompt(cleanQuery);
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, null, query, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        text: `❌ 검색 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /search command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});

// 모델 설계 커맨드 (/design) - 주석처리 (가능성 검토로 대체)
/*
app.command('/design', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const requirements = command.text || '';
    
    if (!requirements.trim()) {
      await respond({ text: '사용법: `/design [요구사항]`\n예: `/design SOC 예측을 위한 LSTM 모델 설계`' });
      return;
    }
    
    // 타임아웃 파싱
    const { timeout: baseTimeout, cleanMessage: cleanRequirements } = parseTimeoutFromMessage(requirements);
    const prompt = buildDesignPrompt(cleanRequirements);
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, null, requirements, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        text: `❌ 설계 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /design command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});
*/

// 데이터 다운로드 커맨드 (/download-data)
app.command('/download-data', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const datasetInfo = command.text || '';
    
    if (!datasetInfo.trim()) {
      await respond({ text: '사용법: `/download-data [데이터셋 정보 또는 URL]`\n예: `/download-data NASA Battery Dataset`' });
      return;
    }
    
    // 타임아웃 파싱
    const { timeout: baseTimeout, cleanMessage: cleanDatasetInfo } = parseTimeoutFromMessage(datasetInfo);
    const prompt = buildDownloadPrompt(cleanDatasetInfo);
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, null, datasetInfo, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        text: `❌ 다운로드 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /download-data command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});

// 모델 개발 커맨드 (/develop)
app.command('/develop', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const designInfo = command.text || '';
    
    if (!designInfo.trim()) {
      await respond({ text: '사용법: `/develop [설계 정보 또는 요구사항]`\n예: `/develop 앞서 설계한 LSTM 모델을 PyTorch로 구현`' });
      return;
    }
    
    // 타임아웃 파싱
    const { timeout: baseTimeout, cleanMessage: cleanDesignInfo } = parseTimeoutFromMessage(designInfo);
    const prompt = buildDevelopPrompt(cleanDesignInfo);
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, null, designInfo, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        text: `❌ 개발 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /develop command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});

// 모델 학습 커맨드 (/train)
app.command('/train', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const args = command.text || '';
    
    if (!args.trim()) {
      await respond({ text: '사용법: `/train [모델 정보 및 학습 설정]`\n예: `/train model.py epochs=50 batch_size=32`' });
      return;
    }
    
    // 타임아웃 파싱
    const { timeout: baseTimeout, cleanMessage: cleanArgs } = parseTimeoutFromMessage(args);
    const prompt = buildTrainPrompt(cleanArgs, '');
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, null, args, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        text: `❌ 학습 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /train command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});

// 모델 테스트 커맨드 (/test)
app.command('/test', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const args = command.text || '';
    
    if (!args.trim()) {
      await respond({ text: '사용법: `/test [모델 정보 및 테스트 설정]`\n예: `/test checkpoint.pth test_data.csv`' });
      return;
    }
    
    // 타임아웃 파싱
    const { timeout: baseTimeout, cleanMessage: cleanArgs } = parseTimeoutFromMessage(args);
    const prompt = buildTrainPrompt(cleanArgs, '');
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, null, args, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        text: `❌ 테스트 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /test command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});

// 선행 연구 분석 커맨드 (/analyze-literature)
app.command('/analyze-literature', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const query = command.text || '';
    
    if (!query.trim()) {
      await respond({ text: '사용법: `/analyze-literature [검색어 또는 논문 정보]`\n예: `/analyze-literature battery state estimation LSTM`' });
      return;
    }
    
    const { timeout: baseTimeout, cleanMessage: cleanQuery } = parseTimeoutFromMessage(query);
    const prompt = buildAnalyzeLiteraturePrompt(cleanQuery);
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, null, query, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        text: `❌ 선행 연구 분석 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /analyze-literature command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});

// 문제 정의 커맨드 (/define-problem) - 주석처리
/*
app.command('/define-problem', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const problemDescription = command.text || '';
    
    if (!problemDescription.trim()) {
      await respond({ text: '사용법: `/define-problem [문제 설명]`\n예: `/define-problem 배터리 SOC 예측 정확도 향상`' });
      return;
    }
    
    const { timeout: baseTimeout, cleanMessage: cleanDescription } = parseTimeoutFromMessage(problemDescription);
    const prompt = buildDefineProblemPrompt(cleanDescription);
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, null, problemDescription, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        text: `❌ 문제 정의 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /define-problem command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});
*/

// 특허 분석 커맨드 (/analyze-patent) - 주석처리
/*
app.command('/analyze-patent', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const patentInfo = command.text || '';
    
    if (!patentInfo.trim()) {
      await respond({ text: '사용법: `/analyze-patent [특허 번호 또는 특허 정보]`\n예: `/analyze-patent US20210000000`' });
      return;
    }
    
    const { timeout: baseTimeout, cleanMessage: cleanPatentInfo } = parseTimeoutFromMessage(patentInfo);
    const prompt = buildAnalyzePatentPrompt(cleanPatentInfo);
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, null, patentInfo, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        text: `❌ 특허 분석 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /analyze-patent command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});
*/

// 아이디어 제안 커맨드 (/suggest-ideas) - 주석처리
/*
app.command('/suggest-ideas', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const context = command.text || '';
    
    if (!context.trim()) {
      await respond({ text: '사용법: `/suggest-ideas [맥락 또는 요구사항]`\n예: `/suggest-ideas 배터리 수명 예측 모델 개발`' });
      return;
    }
    
    const { timeout: baseTimeout, cleanMessage: cleanContext } = parseTimeoutFromMessage(context);
    const prompt = buildSuggestIdeasPrompt(cleanContext);
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, null, context, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        text: `❌ 아이디어 제안 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /suggest-ideas command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});
*/

// 신뢰성 검증 커맨드 (/verify-reliability) - 주석처리
/*
app.command('/verify-reliability', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const targetInfo = command.text || '';
    
    if (!targetInfo.trim()) {
      await respond({ text: '사용법: `/verify-reliability [검증 대상 정보]`\n예: `/verify-reliability 배터리 SOC 예측 모델`' });
      return;
    }
    
    const { timeout: baseTimeout, cleanMessage: cleanTargetInfo } = parseTimeoutFromMessage(targetInfo);
    const prompt = buildVerifyReliabilityPrompt(cleanTargetInfo);
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, null, targetInfo, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        text: `❌ 신뢰성 검증 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /verify-reliability command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});
*/

// 모델 가능성 검토 커맨드 (/review-feasibility) - 신규
app.command('/review-feasibility', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const query = command.text || '';
    
    if (!query.trim()) {
      await respond({ text: '사용법: `/review-feasibility [모델 정보 또는 요구사항]`\n예: `/review-feasibility LSTM 기반 배터리 SOC 예측 모델`' });
      return;
    }
    
    // 타임아웃 파싱
    const { timeout: baseTimeout, cleanMessage: cleanQuery } = parseTimeoutFromMessage(query);
    const prompt = buildReviewFeasibilityPrompt(cleanQuery);
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, command.thread_ts, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        thread_ts: command.thread_ts,
        text: `❌ 가능성 검토 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /review-feasibility command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});

// 알고리즘 서치 커맨드 (/search-algorithm) - 신규
app.command('/search-algorithm', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const query = command.text || '';
    
    if (!query.trim()) {
      await respond({ text: '사용법: `/search-algorithm [알고리즘 또는 아키텍처 이름]`\n예: `/search-algorithm Transformer for battery prediction`' });
      return;
    }
    
    // 타임아웃 파싱
    const { timeout: baseTimeout, cleanMessage: cleanQuery } = parseTimeoutFromMessage(query);
    const prompt = buildSearchAlgorithmPrompt(cleanQuery);
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, command.thread_ts, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        thread_ts: command.thread_ts,
        text: `❌ 알고리즘 검색 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /search-algorithm command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});

// 모델 검증 커맨드 (/validate-model)
app.command('/validate-model', async ({ command, ack, respond, client }) => {
  try {
    await ack();
    const modelInfo = command.text || '';
    
    if (!modelInfo.trim()) {
      await respond({ text: '사용법: `/validate-model [모델 정보]`\n예: `/validate-model LSTM SOC 예측 모델`' });
      return;
    }
    
    const { timeout: baseTimeout, cleanMessage: cleanModelInfo } = parseTimeoutFromMessage(modelInfo);
    const prompt = buildValidateModelPrompt(cleanModelInfo);
    // 프롬프트 길이에 따라 타임아웃 동적 계산
    const timeout = calculateTimeoutFromPrompt(prompt, baseTimeout);
    const result = await executeCursorAgent(prompt, timeout);
    
    if (result.success) {
      // 결과가 나올 때만 메시지 전송 (메인 메시지 없이)
      await formatAndSendResponseToThread(client, command.channel_id, null, modelInfo, result.output, result.error);
    } else {
      await client.chat.postMessage({
        channel: command.channel_id,
        text: `❌ 모델 검증 중 오류가 발생했습니다:\n\`\`\`${result.error || '알 수 없는 오류'}\`\`\``
      });
    }
  } catch (error) {
    console.error('Error in /validate-model command:', error);
    await respond({ text: `❌ 오류가 발생했습니다: ${error.message}` });
  }
});

// 앱 시작
(async () => {
  try {
    const port = process.env.PORT || 3000;
    await app.start(port);
    console.log(`⚡️ Slack 봇이 포트 ${port}에서 실행 중입니다!`);
  } catch (error) {
    console.error('앱 시작 실패:', error);
    process.exit(1);
  }
})();
